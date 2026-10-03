type TranslateArgs = {
  texts: string[];
  sourceLanguage: string;
  targetLanguage: string;
};

const LANGUAGE_MAP: Record<string, string> = {
  en: "en_GB",
  de: "de_DE",
  fr: "fr_FR",
  es: "es_ES",
  it: "it_IT",
  pt: "pt_PT",
  ja: "ja_JP",
  ko: "ko_KR",
  zh: "zh_CN",
  "zh-cn": "zh_CN",
  "zh-tw": "zh_TW",
  th: "th_TH",
  tl: "tl_PH",
  fil: "fil_PH",
  ru: "ru_RU",
  ar: "ar_SA",
  hi: "hi_IN",
  vi: "vi_VN",
  id: "id_ID",
  ms: "ms_MY",
  tr: "tr_TR",
};

function locale(code: string): string {
  const cleaned = code.trim().replace("-", "_");
  const lower = cleaned.toLowerCase();
  return LANGUAGE_MAP[lower] ?? cleaned;
}

export async function translateWithLingvanex({ texts, sourceLanguage, targetLanguage }: TranslateArgs): Promise<string[]> {
  const apiKey = process.env.LINGVANEX_API_KEY;
  if (!apiKey) throw new Error("LINGVANEX_API_KEY is not configured");
  if (!texts.length) return [];

  const data: string | string[] = texts.length === 1 ? texts[0] : texts;
  const response = await fetch("https://api-b2b.backenster.com/b1/api/v3/translate", {
    method: "POST",
    headers: {
      Authorization: apiKey,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      platform: "api",
      from: locale(sourceLanguage),
      to: locale(targetLanguage),
      data,
    }),
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error(`Lingvanex returned HTTP ${response.status}`);
  }
  const payload = (await response.json()) as { result?: string | string[]; err?: unknown };
  if (payload.err) throw new Error("Lingvanex returned an error");
  if (Array.isArray(payload.result)) return payload.result.map((value) => String(value));
  if (typeof payload.result === "string") return [payload.result];
  throw new Error("Lingvanex returned an invalid response");
}
