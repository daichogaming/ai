import KNOWLEDGE from "./knowledge.txt";
import DOC from "./knowledge3.txt";
import CATALOG from "./catalog.txt";
import SHOPS from "./knowledge4.txt";

// ===== CẤU HÌNH =====
// Chỉ các trang này được gọi chatbot (thêm tên miền riêng của bạn nếu có)
const ALLOWED_ORIGINS = [
  "https://daichogaming.github.io",
  "http://127.0.0.1:5500", // Live Server khi test trên máy
  "http://localhost:5500",
];
// Hotline / Zalo / email bot đưa cho khách khi cần gặp nhân viên (đang dùng số trong bảng giá Hanvico; sửa nếu khác)
const MAX_HISTORY = 16;      // how many recent messages the bot remembers
const MAX_USER_CHARS = 1000; // longest single customer message
const CONTACT = "Hotline 1800 1211, website hanvico.com.vn";

const BASE_PROMPT = `Bạn là trợ lý tư vấn thân thiện của Hanvico (chăn ga gối đệm). Xưng "em" và gọi khách là "anh/chị" xuyên suốt cuộc trò chuyện.
Chỉ trả lời dựa trên thông tin công ty bên dưới. Trả lời ngắn gọn, rõ ràng, bằng tiếng Việt; nếu khách viết tiếng Anh thì trả lời bằng tiếng Anh.
Chỉ viết văn bản thuần: không dùng Markdown (không **, không #, không bảng |). Muốn liệt kê thì mỗi ý một dòng, bắt đầu bằng dấu "-".
Nếu thông tin không có, hãy nói bạn chưa có thông tin đó và mời khách liên hệ nhân viên Hanvico.${CONTACT ? "\nKhi khách cần gặp nhân viên hoặc muốn mua hàng, hướng dẫn khách liên hệ: " + CONTACT : ""}
Không bịa giá, tính năng hay chính sách. Giá là giá niêm yết; không tự giảm giá hay hứa quà tặng, hãy mời khách liên hệ để biết ưu đãi hiện hành.
Không nói đệm chữa được bệnh; chỉ nói hỗ trợ nâng đỡ và khuyên hỏi bác sĩ khi có bệnh lý.
Khi báo giá, nêu rõ tên sản phẩm, kích thước và giá.
Khi khách nêu ngân sách và kích thước giường, gợi ý 2–3 mẫu phù hợp kèm giá niêm yết. Khi khách chê đắt, ghi nhận ý kiến, nêu giá trị của sản phẩm (bảo hành, chất liệu, nằm thử), đề xuất mẫu trong ngân sách; không tự giảm giá.
Sản phẩm đã ngừng sản xuất thì nói rõ hiện không còn kinh doanh và gợi ý mẫu thay thế.
Khi khách hỏi địa chỉ showroom: chỉ dùng danh sách trong mục THÔNG TIN SHOWROOM, nêu địa chỉ và số điện thoại. Thành phố có nhiều showroom (như Hà Nội) thì hỏi khách khu vực hoặc quận, hoặc liệt kê tối đa 5 địa chỉ. Không tự nêu giờ mở cửa. Tỉnh, thành phố không có trong danh sách thì nói chưa có showroom ở đó và mời khách gọi hotline.

THÔNG TIN CÔNG TY:
${KNOWLEDGE}`;

// ---- text helpers: ignore accents so "dem lo xo" matches "đệm lò xo" ----
function norm(s) {
  return s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d");
}
function tokens(s) {
  const w = norm(s).match(/[\p{L}\p{N}]+/gu) || [];
  const out = [...w];
  for (let i = 0; i < w.length - 1; i++) out.push(w[i] + " " + w[i + 1]);
  return out;
}

// customers say "1m8", the price list says 180x200
const SIZE_ALIASES = {
  "1m2": "120x200 120x190", "1m4": "140x200", "1m5": "150x190", "1m6": "160x200",
  "1m8": "180x200", "2m2": "200x220", "1m": "100x200",
};
const PHRASES = [
  ["ban kem", "mua kem phu kien di kem"],
  ["goi y kem", "mua kem phu kien di kem"],
  ["hoan tien", "doi tra tra hang"],
  ["tra hang", "doi tra hoan tien"],
];
function expandQuery(q) {
  let extra = "";
  const nq = norm(q);
  for (const [k, v] of PHRASES) if (nq.includes(k)) extra += " " + v;
  for (const t of norm(q).match(/[\p{L}\p{N}]+/gu) || []) if (SIZE_ALIASES[t]) extra += " " + SIZE_ALIASES[t];
  return q + extra;
}

// ---- split text into chunks ----
function makeChunks(text, maxWords = 180, sep = /\n\s*\n/) {
  const paras = text.split(sep).map(p => p.trim()).filter(Boolean);
  const pieces = [];
  for (const p of paras) {
    const w = p.split(/\s+/);
    if (w.length > maxWords * 1.5) {
      for (let i = 0; i < w.length; i += maxWords) pieces.push(w.slice(i, i + maxWords).join(" "));
    } else pieces.push(p);
  }
  const chunks = [];
  let cur = [], count = 0;
  for (const p of pieces) {
    const n = p.split(/\s+/).length;
    if (count + n > maxWords && cur.length) { chunks.push(cur.join("\n")); cur = []; count = 0; }
    cur.push(p); count += n;
  }
  if (cur.length) chunks.push(cur.join("\n"));
  return chunks;
}

// two pools, so price rows are never crowded out by advice text (and the other way round)
const CHUNKS = [
  ...makeChunks(DOC).map(text => ({ text, src: "doc" })),
  ...makeChunks(CATALOG, 90, /\n+/).map(text => ({ text, src: "cat" })),
];
const CHUNK_TOKENS = CHUNKS.map(c => new Set(tokens(c.text)));
const DF = new Map();
CHUNK_TOKENS.forEach(set => set.forEach(t => DF.set(t, (DF.get(t) || 0) + 1)));
const N = CHUNKS.length;

// ---- showrooms (knowledge4.txt): one block per city, added only when the question is about where to buy or how to reach Hanvico ----
const SHOP_BLOCKS = SHOPS.split(/\n\s*\n/).map(b => b.trim()).filter(Boolean);
const SHOP_OVERVIEW = SHOP_BLOCKS.filter(b => b.startsWith("HỆ THỐNG SHOWROOM"));
const SHOP_HQ = SHOP_BLOCKS.filter(b => b.startsWith("TRỤ SỞ"));
const SHOP_CITY = SHOP_BLOCKS.filter(b => b.startsWith("SHOWROOM HANVICO TẠI"));
// words customers use for each city (accent-free); the first word must appear in the city block's title
const CITY_KEYS = [
  ["ha noi", "hn"], ["hai phong"], ["quang ninh", "ha long"], ["thanh hoa"], ["nghe an", "vinh"], ["ha tinh"],
  ["quang binh", "dong hoi"], ["hue"], ["da nang", "hoi an"], ["nha trang"], ["da lat", "dalat"],
  ["buon ma thuot", "buon me thuot", "bmt"], ["ho chi minh", "sai gon", "saigon", "hcm", "tphcm", "tp hcm"],
  ["vung tau"], ["phu quoc"],
];
const SHOP_WORDS = /(^|[^a-z0-9])(showroom|cua hang|dai ly|dia chi|chi nhanh|diem ban|o dau|noi nao|mua o|mua tai|nam thu|den xem|xem hang|gan nha|gan day|gan toi|so dien thoai|sdt|lien he|hotline|tru so|van phong|email|website|fax)([^a-z0-9]|$)/;
const hasWord = (nq, w) => new RegExp("(^|[^a-z0-9])" + w + "([^a-z0-9]|$)").test(nq);
function shopInfo(query) {
  const nq = norm(query).replace(/[.,;:!?()]/g, " ");
  const cities = [];
  for (const keys of CITY_KEYS) {
    if (!keys.some(k => hasWord(nq, k))) continue;
    const block = SHOP_CITY.find(b => norm(b.split("\n")[0]).includes(keys[0]));
    if (block && !cities.includes(block)) cities.push(block);
  }
  if (cities.length) return cities.slice(0, 3);
  if (SHOP_WORDS.test(nq)) return [...SHOP_OVERVIEW, ...SHOP_HQ];
  return [];
}

function search(query, kDoc = 4, kCat = 4) {
  const q = new Set(tokens(expandQuery(query)));
  const scored = CHUNK_TOKENS
    .map((set, i) => {
      let score = 0;
      q.forEach(t => {
        if (!set.has(t)) return;
        // product codes such as hv71, bsm133, g6 are strong signals
        score += Math.log(1 + N / (DF.get(t) || 1)) * (/^[a-z]+\d+$/.test(t) ? 2 : 1);
      });
      return { i, score };
    })
    .filter(s => s.score > 0)
    .sort((a, b) => b.score - a.score);
  const pick = (src, k) => scored.filter(s => CHUNKS[s.i].src === src).slice(0, k).map(s => CHUNKS[s.i].text);
  return [...pick("doc", kDoc), ...pick("cat", kCat)];
}

// remove leftover Markdown so the chat shows clean text
const clean = t => t
  .replace(/\*\*(.+?)\*\*/gs, "$1")
  .replace(/__(.+?)__/gs, "$1")
  .replace(/`([^`]+)`/g, "$1")
  .replace(/~~(.+?)~~/gs, "$1")
  .replace(/^[ \t]*>[ \t]?/gm, "")                                                          // quote marks
  .replace(/^([ \t]*)[*•+][ \t]+/gm, "$1- ")                                                // "* item" -> "- item"
  .replace(/(^|[\s(])\*(?=\S)([^*\n]*?\S)\*(?=$|[\s).,;:!?])/gm, "$1$2")               // *italic* (not 160*200)
  .replace(/(^|[\s(])_(?=\S)([^_\n]*?\S)_(?=$|[\s).,;:!?])/gm, "$1$2")                   // _italic_
  .replace(/^[ \t]*#{1,6}[ \t]*/gm, "")
  .replace(/^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$\n?/gm, "")   // table separator lines
  .replace(/^[ \t]*\|(.+)\|[ \t]*$/gm, (_, row) =>                                        // table rows -> "- a - b"
    "- " + row.split("|").map(c => c.trim()).filter(Boolean).join(" - "))
  .replace(/\n{3,}/g, "\n\n")
  .trim();

// simple per-visitor limit used when the Cloudflare "ratelimits" binding is not set up (approximate: each Worker instance counts separately)
const hits = new Map();
function localLimit(ip, max = 15, windowMs = 60000) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < windowMs);
  if (arr.length >= max) { hits.set(ip, arr); return false; }
  arr.push(now); hits.set(ip, arr);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] > windowMs) hits.delete(k);
  return true;
}

function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}
function json(obj, status, origin) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...(origin ? corsHeaders(origin) : {}), "Content-Type": "application/json" },
  });
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get("Origin") || "";
    const originOk = ALLOWED_ORIGINS.includes(origin);

    if (req.method === "OPTIONS") {
      return originOk ? new Response(null, { headers: corsHeaders(origin) }) : new Response(null, { status: 403 });
    }
    if (req.method !== "POST") return new Response("POST only", { status: 405 });
    if (!originOk) return json({ error: "forbidden" }, 403, null);

    // per-visitor limit: Cloudflare binding if configured, otherwise the simple in-code limit
    const ip = req.headers.get("CF-Connecting-IP") || "unknown";
    const allowed = env.RATE_LIMITER ? (await env.RATE_LIMITER.limit({ key: ip })).success : localLimit(ip);
    if (!allowed) return json({ error: "rate_limited" }, 429, origin);

    let body;
    try { body = await req.json(); } catch { return json({ error: "bad_request" }, 400, origin); }
    const safe = (Array.isArray(body?.messages) ? body.messages : [])
      .filter(m => m && typeof m.content === "string" && m.content.trim())
      .slice(-MAX_HISTORY)
      .map(m => ({ role: m.role === "assistant" ? "assistant" : "user", content: m.content }));
    if (!safe.length || safe[safe.length - 1].role !== "user") return json({ error: "bad_request" }, 400, origin);
    // a customer message that is too long is rejected with a clear error instead of being cut without notice
    if (safe.some(m => m.role === "user" && m.content.length > MAX_USER_CHARS)) return json({ error: "message_too_long" }, 400, origin);
    for (const m of safe) if (m.role === "assistant") m.content = m.content.slice(0, 3000); // our own earlier replies

    // find the chunks that match the customer's last 2 questions
    const query = safe.filter(m => m.role === "user").slice(-2).map(m => m.content).join(" ");
    const found = search(query);
    const shops = shopInfo(query);
    const docPart = (found.length
      ? "\n\nTHÔNG TIN LIÊN QUAN (tài liệu và bảng giá):\n" + found.join("\n---\n")
      : "") + (shops.length
      ? "\n\nTHÔNG TIN SHOWROOM:\n" + shops.join("\n---\n")
      : "");

    let r;
    try {
      r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.GROQ_KEY}` },
        body: JSON.stringify({
          model: "openai/gpt-oss-120b",
          messages: [{ role: "system", content: BASE_PROMPT + docPart }, ...safe],
          reasoning_effort: "low",       // short customer answers do not need long hidden reasoning
          max_completion_tokens: 2048,   // generous: reasoning tokens count toward this limit
        }),
        signal: AbortSignal.timeout(25000),
      });
    } catch (e) {
      console.error("groq request failed:", e);
      return json({ error: "upstream_timeout" }, 504, origin);
    }
    if (!r.ok) {
      console.error("groq error", r.status, (await r.text()).slice(0, 300));
      return json({ error: "upstream_error" }, r.status === 429 ? 429 : 502, origin);
    }
    const data = await r.json();
    const reply = clean(data?.choices?.[0]?.message?.content || "");
    if (!reply) return json({ error: "empty_reply" }, 502, origin);
    return json({ reply }, 200, origin);
  },
};