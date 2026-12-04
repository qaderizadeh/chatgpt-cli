import fs from "node:fs/promises";

const dir = "D:/ai-cli";

const formatterSource = await fs.readFile(
    dir + "/assistant-copy-formatter.mjs",
    "utf8"
);

const encoded = Buffer.from(formatterSource).toString("base64");

const targets = await (await fetch(
    "http://127.0.0.1:9222/json/list"
)).json();

const page = targets.find(
    t => t.type === "page" && t.url.includes("chatgpt.com")
);

if (!page) throw new Error("ChatGPT tab not found.");

const ws = new WebSocket(page.webSocketDebuggerUrl);

await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
});

let id = 0;
const pending = new Map();

ws.onmessage = event => {
    const m = JSON.parse(event.data);
    const p = pending.get(m.id);

    if (!p) return;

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
    const expression = `(async () => {
        const formatter = await import(
            URL.createObjectURL(
                new Blob(
                    [atob("${encoded}")],
                    { type: "text/javascript" }
                )
            )
        );

        const frame = await import(
            "https://chatgpt.com/unauth-mweb/assets/frame-support-Vr-7jxY-.js"
        );

        const copy = await import(
            "https://chatgpt.com/unauth-mweb/assets/assistant-copy-text-CLW1DN2u.js"
        );

        const messages = [
            ...document.querySelectorAll(
                '[data-message-role="assistant"]'
            )
        ];

        const output = [];

        for (let index = 0; index < messages.length; index++) {
            const message = messages[index];

            const root =
                message.querySelector("[data-assistant-markdown]") ||
                message;

            const fallback = frame.p(root);

            const built = await copy.formatAssistantCopySnapshot(
                frame._(root),
                fallback
            );

            const builtin = typeof built === "string"
                ? built
                : await built["text/plain"];

            const custom = formatter.formatMarkdown(root);

            if (builtin === custom) continue;

            let position = 0;

            while (
                position < Math.max(builtin.length, custom.length) &&
                builtin[position] === custom[position]
            ) {
                position++;
            }

            const start = Math.max(0, position - 100);

            output.push({
                index,
                messageId: message.id,
                firstDifference: position,

                builtinContext: builtin.slice(
                    start,
                    position + 180
                ),

                customContext: custom.slice(
                    start,
                    position + 180
                ),

                builtinLength: builtin.length,
                customLength: custom.length,

                codeBlocks: [
                    ...root.querySelectorAll("pre")
                ].map(pre => ({
                    language: pre.querySelector("code")
                        ?.getAttribute("data-code-language"),
                    textLength: pre.textContent.length,
                    textEnd: pre.textContent.slice(-50),
                    html: pre.outerHTML.slice(0, 1200)
                }))
            });
        }

        return JSON.stringify(output);
    })()`;

    const result = await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true
    });

    if (result.exceptionDetails) {
        throw new Error(
            result.exceptionDetails.exception?.description ||
            result.exceptionDetails.text
        );
    }

    const output = JSON.parse(result.result.value);

    await fs.writeFile(
        dir + "/format-difference-details.json",
        JSON.stringify(output, null, 2),
        "utf8"
    );

    console.log(JSON.stringify(output, null, 2));

} finally {
    ws.close();
}