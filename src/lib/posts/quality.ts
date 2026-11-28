import { marked } from 'marked';

export interface QualityInput {
  title: string; slug: string; description: string; body: string;
  cover: string; coverAlt: string; translationKey: string; lang: string;
}

/** Advisory checks run locally and never fetch URLs or block publication. */
export function postQualityHints(post: QualityInput): string[] {
  const hints: string[] = [];
  if (!post.title.trim()) hints.push('填写标题，便于读者和搜索引擎识别主题。');
  else if (post.title.length > 80) hints.push('标题较长，建议精简到 80 字以内。');
  if (post.description.trim().length < 30) hints.push('摘要偏短，建议补充文章解决的问题及主要结论。');
  if (!post.slug || /^post-[a-f0-9-]+$/.test(post.slug)) hints.push('建议设置简短、能表达主题的 URL 标识。');
  else if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(post.slug)) hints.push('URL 标识应仅使用小写字母、数字和短横线。');
  if (post.cover && !post.coverAlt.trim()) hints.push('为封面填写替代文本，帮助使用屏幕阅读器的读者。');
  if (post.lang === 'en' && !post.translationKey.trim()) hints.push('若有中文原文，为两个版本设置相同的翻译关联标识。');
  let missingCodeLanguage = false;
  let missingImageAlt = false;
  let insecureLink = false;
  marked.walkTokens(marked.lexer(post.body), (token) => {
    if (token.type === 'code' && !token.lang?.trim()) missingCodeLanguage = true;
    if (token.type === 'image' && !token.text.trim()) missingImageAlt = true;
    if (token.type === 'link' && /^http:\/\//i.test(token.href)) insecureLink = true;
  });
  if (missingCodeLanguage) hints.push('部分代码块未标注语言，可填写 ts、python、bash 等。');
  if (missingImageAlt) hints.push('部分正文图片缺少替代文本，请在 ![这里] 中描述图片。');
  if (insecureLink) hints.push('存在 HTTP 外链，建议确认目标网站是否提供 HTTPS。');
  return hints;
}
