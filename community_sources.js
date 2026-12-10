const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { translatePostTitles } = require('./translate_ko');

const HN_API_URL = 'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=';
const HN_ITEM_URL = 'https://news.ycombinator.com/item?id=';
const REDDIT_BASE_URL = 'https://www.reddit.com';
const REDDIT_SUBREDDITS = ['artificial', 'singularity'];
const HN_LIMIT = 8;
const HN_FETCH_SIZE = 30;
const HN_AI_KEYWORDS = /\b(ai|a\.i\.|llms?|gpt\S*|chatgpt|openai|anthropic|claude|gemini|deepseek|kimi|qwen|grok|mistral|llama|copilot|codex|agents?|agentic|machine learning|neural|foundation models?|language models?|diffusion|transformers?|inference|fine-?tun\w*|amodei|altman|hassabis)\b/i;
const REDDIT_LIMIT_PER_SUBREDDIT = 3;
const REDDIT_CANDIDATE_LIMIT = 15;
const COMMUNITY_URL_PATTERN = /https:\/\/(?:news\.ycombinator\.com\/item\?id=\d+|www\.reddit\.com\/r\/\w+\/comments\/[^\s)\]]+)/g;
const BROWSER_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const MARKDOWN_SAFE_CHARS = { '[': '［', ']': '］', '(': '（', ')': '）', '*': '＊', '`': 'ˋ' };

function sanitizeTitle(title) {
  return String(title)
    .replace(/[[\]()*`]/g, ch => MARKDOWN_SAFE_CHARS[ch])
    .replace(/\s+/g, ' ')
    .trim();
}

function toSafeUrl(url) {
  if (!/^https?:\/\//i.test(url)) return null;
  return url.replace(/\s/g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');
}

function normalizeHackerNewsHit(hit) {
  const discussionUrl = `${HN_ITEM_URL}${hit.objectID}`;
  return {
    title: hit.title.replace(/\s+/g, ' ').trim(),
    score: hit.points,
    comments: hit.num_comments,
    url: toSafeUrl(hit.url || '') || discussionUrl,
    discussionUrl,
  };
}

function isAiRelatedHit(hit) {
  return Boolean(hit.title) && HN_AI_KEYWORDS.test(hit.title);
}

function collectKnownCommunityUrls(reportsDir, lookbackDays) {
  const known = new Set();
  if (!fs.existsSync(reportsDir)) return known;
  const recentFiles = fs.readdirSync(reportsDir)
    .filter(f => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
    .sort()
    .slice(-lookbackDays);
  for (const file of recentFiles) {
    const text = fs.readFileSync(path.join(reportsDir, file), 'utf-8');
    for (const match of text.matchAll(COMMUNITY_URL_PATTERN)) known.add(match[0]);
  }
  console.log(`  [커뮤니티 중복제거] 최근 ${recentFiles.length}일치에서 ${known.size}개 URL 로드`);
  return known;
}

async function fetchHackerNewsTop(knownUrls) {
  console.log('\n[🔶 Hacker News] AI 인기글 수집 중...');
  try {
    const response = await fetch(`${HN_API_URL}${HN_FETCH_SIZE}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { hits } = await response.json();
    const posts = hits.filter(isAiRelatedHit).map(normalizeHackerNewsHit)
      .filter(p => !knownUrls.has(p.discussionUrl)).slice(0, HN_LIMIT);
    console.log(`  → 프론트페이지 ${hits.length}개 중 AI 관련·신규 ${posts.length}개`);
    return await translatePostTitles(posts);
  } catch (e) {
    console.warn(`  [HN 오류] ${e.message}`);
    return [];
  }
}

function readRedditPostsInPage(limit) {
  return Array.from(document.querySelectorAll('shreddit-post')).slice(0, limit).map(el => ({
    title: el.getAttribute('post-title') || '',
    score: Number(el.getAttribute('score')),
    comments: Number(el.getAttribute('comment-count')),
    permalink: el.getAttribute('permalink') || '',
  }));
}

function normalizeRedditPost(raw, subreddit) {
  return {
    title: raw.title,
    score: raw.score,
    comments: raw.comments,
    url: toSafeUrl(`${REDDIT_BASE_URL}${raw.permalink}`),
    subreddit,
  };
}

async function fetchSubredditTop(context, subreddit, knownUrls) {
  const page = await context.newPage();
  try {
    await page.goto(`${REDDIT_BASE_URL}/r/${subreddit}/top/?t=day`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('shreddit-post', { timeout: 15000 });
    await page.mouse.wheel(0, 4000);
    await page.waitForTimeout(2000);
    const raw = await page.evaluate(readRedditPostsInPage, REDDIT_CANDIDATE_LIMIT);
    return raw
      .filter(p => p.title && p.permalink.startsWith('/r/'))
      .map(p => normalizeRedditPost(p, subreddit))
      .filter(p => !knownUrls.has(p.url))
      .slice(0, REDDIT_LIMIT_PER_SUBREDDIT);
  } catch (e) {
    console.warn(`  [Reddit 오류] r/${subreddit}: ${e.message}`);
    return [];
  } finally {
    await page.close();
  }
}

async function fetchRedditTop(knownUrls) {
  console.log('\n[👾 Reddit] 인기글 수집 중...');
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ locale: 'en-US', userAgent: BROWSER_USER_AGENT });
    const posts = [];
    for (const subreddit of REDDIT_SUBREDDITS) {
      const subredditPosts = await fetchSubredditTop(context, subreddit, knownUrls);
      console.log(`  r/${subreddit} → ${subredditPosts.length}개`);
      posts.push(...subredditPosts);
    }
    return await translatePostTitles(posts);
  } finally {
    await browser.close();
  }
}

function formatVotes(post) {
  return `▲ ${post.score.toLocaleString('en-US')} · 💬 ${post.comments.toLocaleString('en-US')}`;
}

function buildHackerNewsSection(posts) {
  const heading = '## 🔶 Hacker News AI 인기글';
  if (posts.length === 0) return `${heading}\n\n(오늘 프론트페이지에 AI 관련 글 없음)\n`;
  const lines = posts.map((p, i) =>
    `${i + 1}. ${sanitizeTitle(p.title)} (${formatVotes(p)}) — [원문](${p.url}) · [토론](${p.discussionUrl})`);
  return `${heading}\n\n${lines.join('\n')}\n`;
}

function buildRedditSection(posts) {
  const heading = '## 👾 Reddit 인기글 (AI 전반)';
  if (posts.length === 0) return `${heading}\n\n(수집된 글 없음)\n`;
  const lines = posts.map((p, i) =>
    `${i + 1}. [r/${p.subreddit}] ${sanitizeTitle(p.title)} (${formatVotes(p)}) — [원문](${p.url})`);
  return `${heading}\n\n${lines.join('\n')}\n`;
}

module.exports = {
  sanitizeTitle,
  toSafeUrl,
  collectKnownCommunityUrls,
  fetchHackerNewsTop,
  fetchRedditTop,
  buildHackerNewsSection,
  buildRedditSection,
};
