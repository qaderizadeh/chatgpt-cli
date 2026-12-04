const targets = await (await fetch("http://127.0.0.1:9222/json/list")).json();
const page = targets.find(t => t.type === "page");

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);

let id = 0;
const pending = new Map();

ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (!m.id || !pending.has(m.id)) return;
    const p = pending.get(m.id);
    pending.delete(m.id);
    m.error ? p.reject(m.error) : p.resolve(m.result);
};

function send(method, params = {}) {
    const requestId = ++id;
    return new Promise((resolve, reject) => {
        pending.set(requestId, { resolve, reject });
        ws.send(JSON.stringify({ id: requestId, method, params }));
    });
}

try {
    const r = await send("Runtime.evaluate", {
        returnByValue: true,
        expression: `JSON.stringify({
          url: location.href,
          title: document.title,
          composer: document.querySelector('textarea[placeholder="Ask ChatGPT"]')?.value,
          body: document.body.innerText.slice(-4000),
          messages: [...document.querySelectorAll('[data-message-author-role]')].map(e => ({
            role: e.getAttribute('data-message-author-role'),
            text: e.innerText.slice(0, 1000)
          })),
          copyButtons: [...document.querySelectorAll('button')].map(b => ({
            label: b.getAttribute('aria-label'),
            title: b.title,
            text: b.innerText
          })).filter(b => /copy/i.test([b.label,b.title,b.text].join(' ')))
        })`
    });

    console.log(JSON.stringify(JSON.parse(r.result.value), null, 2));
} finally {
    ws.close();
}
