/** Localizable text used by content definitions. Either a plain string or a per-language map. */
export type LocalizedText = string | { en?: string; ko?: string; [lang: string]: string | undefined };

export type Lang = 'ko' | 'en';

export function tr(text: LocalizedText | undefined, lang: Lang, fallback = ''): string {
  if (text === undefined) return fallback;
  if (typeof text === 'string') return text;
  return text[lang] ?? text.en ?? text.ko ?? Object.values(text).find(Boolean) ?? fallback;
}
