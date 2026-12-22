// Keep the original capture for provenance. Only the catalogue copy is normalized.
export function cleanCaption(raw) {
  return String(raw ?? '')
    .replace(/^[\d,.]+[kmb]?\s+likes?,\s*[\d,.]+[kmb]?\s+comments?\s*[-–—]\s*[@\w.]+\s+on\s+[^:\n]{1,60}:\s*/iu, '')
    .trim().replace(/^["“]/u, '').replace(/["”]\.?\s*$/u, '')
    .replace(/(?:\s*#[\p{L}\p{N}_]+)+\s*$/gu, '')
    .replace(/\s*\[[^\[\]\n]*,[^\[\]\n]*\]\s*$/u, '')
    .trim().replace(/["”]$/u, '').trim();
}
