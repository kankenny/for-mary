const STORE = "media-v1";
const KEEP = /\/(media|memories)\/[^/]+\.(mp3|mp4|jpe?g|png)$/i;
const pending = new Map();

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key !== STORE) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

function save(url) {
  if (!pending.has(url)) {
    const job = fetch(url, { cache: "no-store" })
      .then(async (res) => {
        if (res.status !== 200) return;
        const store = await caches.open(STORE);
        await store.put(url, res);
      })
      .catch(() => {})
      .finally(() => pending.delete(url));
    pending.set(url, job);
  }
  return pending.get(url);
}

async function slice(res, range) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!match || (match[1] === "" && match[2] === "")) return res;
  const body = await res.arrayBuffer();
  const size = body.byteLength;
  let start;
  let end;
  if (match[1] === "") {
    start = Math.max(0, size - Number(match[2]));
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  }
  if (start >= size || start > end) {
    return new Response(null, {
      status: 416,
      headers: { "Content-Range": `bytes */${size}` },
    });
  }
  return new Response(body.slice(start, end + 1), {
    status: 206,
    headers: {
      "Content-Type":
        res.headers.get("Content-Type") || "application/octet-stream",
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Content-Length": String(end - start + 1),
      "Accept-Ranges": "bytes",
    },
  });
}

let queue = [];
let filling = null;

async function drain() {
  while (queue.length) {
    const key = queue.shift();
    if (!(await caches.match(key))) await save(key);
  }
}

function keys(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const url = new URL(raw, self.registration.scope);
    if (url.origin === location.origin && KEEP.test(url.pathname)) {
      out.push(url.origin + url.pathname);
    }
  }
  return out;
}

self.addEventListener("message", (event) => {
  queue = [...keys(event.data?.save), ...keys(event.data?.fill)];
  if (!filling) filling = drain().finally(() => (filling = null));
  event.waitUntil(filling);
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== location.origin || !KEEP.test(url.pathname)) return;
  const key = url.origin + url.pathname;
  event.respondWith(
    (async () => {
      const hit = await caches.match(key);
      const range = request.headers.get("range");
      if (hit) return range ? slice(hit, range) : hit;
      event.waitUntil(save(key));
      return fetch(request);
    })(),
  );
});
