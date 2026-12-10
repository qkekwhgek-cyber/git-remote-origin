const TRANSLATE_URL = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=ko&dt=t&q=';
const TRANSLATE_DELAY_MS = 300;
const HANGUL_PATTERN = /[가-힣]/;

async function translateToKorean(text) {
  const response = await fetch(`${TRANSLATE_URL}${encodeURIComponent(text)}`);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = await response.json();
  const translated = data[0].map(part => part[0]).join('').trim();
  if (!translated) throw new Error('빈 번역 결과');
  return translated;
}

async function translatePostTitle(post) {
  if (HANGUL_PATTERN.test(post.title)) return post;
  try {
    return { ...post, title: await translateToKorean(post.title), originalTitle: post.title };
  } catch (e) {
    console.warn(`  [번역 오류] 원문 유지: ${e.message}`);
    return post;
  }
}

async function translatePostTitles(posts) {
  const translated = [];
  for (const post of posts) {
    translated.push(await translatePostTitle(post));
    await new Promise(resolve => setTimeout(resolve, TRANSLATE_DELAY_MS));
  }
  const translatedCount = translated.filter(p => HANGUL_PATTERN.test(p.title)).length;
  console.log(`  [번역] ${translatedCount}/${translated.length}개 한글 제목`);
  return translated;
}

module.exports = { translatePostTitles };
