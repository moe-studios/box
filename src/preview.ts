// The extension selects a candidate, never a browser-supplied MIME type.
// Check a bounded prefix even when a viewer asks for a later byte range.
type Detector = (header: string, bytes: Uint8Array, size: number) => boolean;
const formats = new Map<string, { type: string; matches: Detector }>();
function allow(extensions: string, type: string, matches: Detector) {
  for (const ext of extensions.split(" ")) formats.set(ext, { type, matches });
}
allow("jpg jpeg jfif", "image/jpeg", (h) => h.startsWith("\xff\xd8\xff"));
allow("png apng", "image/png", (h) =>
  h.startsWith("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"),
);
allow("gif", "image/gif", (h) => /^GIF8[79]a/.test(h));
allow(
  "webp",
  "image/webp",
  (h) => h.startsWith("RIFF") && h.startsWith("WEBPVP8", 8),
);
allow("avif", "image/avif", (h) => /^ftyp(avi[fs])/.test(h.slice(4)));
allow(
  "bmp",
  "image/bmp",
  (h) => h.startsWith("BM") && h.slice(6, 10) === "\0\0\0\0",
);
allow(
  "wav",
  "audio/wav",
  (h) => h.startsWith("RIFF") && h.startsWith("WAVE", 8),
);
allow("flac", "audio/flac", (h) => h.startsWith("fLaC"));
allow("mp3", "audio/mpeg", (h) =>
  /^(ID3[\x02-\x04]|\xff[\xfb\xfa\xf3\xf2\xe3\xe2])/.test(h),
);
allow(
  "ogg oga opus",
  "audio/ogg",
  (h) => h.startsWith("OggS\0") && /OpusHead|\x01vorbis|FLAC/.test(h),
);
allow(
  "ogv",
  "video/ogg",
  (h) => h.startsWith("OggS\0") && h.includes("\x80theora"),
);
const mp4: Detector = (h) =>
  /^ftyp(?:isom|iso[2-9]|mp4[12]|avc1|M4[AV] |dash|MSNV)/.test(h.slice(4));
allow("mp4 m4v", "video/mp4", mp4);
allow("m4a", "audio/mp4", mp4);
const webm: Detector = (h) =>
  h.startsWith("\x1a\x45\xdf\xa3") && h.includes("\x42\x82\x84webm");
allow("webm", "video/webm", webm);
allow("weba", "audio/webm", webm);
allow("txt log md", "text/plain; charset=utf-8", (_, bytes, size) => {
  try {
    const text = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: false,
    }).decode(bytes, { stream: size > bytes.length });
    return (
      !/[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(text) &&
      !/^\s*(?:<|%PDF-|MZ|GIF8[79]a|PK\x03\x04)/i.test(text)
    );
  } catch {
    return false;
  }
});

export async function preview(bucket: R2Bucket, obj: R2Object, name: string) {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase();
  const candidate = ext && formats.get(ext);
  if (!candidate || !obj.size) return null;
  const part = await bucket.get(obj.key, {
    range: { offset: 0, length: Math.min(512, obj.size) },
  });
  if (!part) return null;
  const bytes = new Uint8Array(await part.arrayBuffer());
  const header = String.fromCharCode(...bytes);
  if (!candidate.matches(header, bytes, obj.size)) return null;
  return {
    type: candidate.type,
    complete: bytes.length === obj.size ? bytes : null,
  };
}
