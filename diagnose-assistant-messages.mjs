import fs from "node:fs/promises";

const directory = "D:/ai-cli";

const formatterSource = await fs.readFile(
    directory + "/assistant-copy-formatter.mjs",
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
    const message = JSON.parse(event.data);
    const request = pending.get(message.id);

    if (!request) return;

    pending.delete(message.id);

    message.error
        ? request.reject(message.error)
        : request.resolve(message.result);
};

function send(method, params = {}) {
    const requestId = ++id;

    return new Promise((resolve, reject) => {
        pending.set(requestId, { resolve, reject });

        ws.send(JSON.stringify({
            id: requestId,
            method,
            params
        }));
    });
}

try {
    const expression = `(async () => {
        const source = atob("${encoded}");

        const blob = new Blob(
            [source],
            { type: "text/javascript" }
        );

        const formatter = await import(
            URL.createObjectURL(blob)
        );

        const frame = await import(
            "https://chatgpt.com/unauth-mweb/assets/frame-support-Vr-7jxY-.js"
        );

        const copyModule = await import(
            "https://chatgpt.com/unauth-mweb/assets/assistant-copy-text-CLW1DN2u.js"
        );

        const messages = [
            ...document.querySelectorAll(
                '[data-message-role="assistant"]'
            )
        ];

        const results = [];

        for (let index = 0; index < messages.length; index++) {
            const message = messages[index];

            const root =
                message.querySelector("[data-assistant-markdown]") ||
                message;

            const fallback = frame.p(root);
            const snapshot = frame._(root);

            let builtin = "";
            let custom = "";

            try {
                const formatted =
                    await copyModule.formatAssistantCopySnapshot(
                        snapshot,
                        fallback
                    );

                builtin = typeof formatted === "string"
                    ? formatted
                    : await formatted["text/plain"];
            } catch (error) {
                builtin = "ERROR: " + String(error);
            }

            try {
                custom = formatter.formatMarkdown(root);
            } catch (error) {
                custom = "ERROR: " + String(error);
            }

            results.push({
                index,
                id: message.id,
                messageTextLength: message.innerText.length,
                fallbackLength: fallback.length,
                builtinLength: builtin.length,
                customLength: custom.length,
                identical: builtin === custom,
                builtinPreview: builtin.slice(0, 150),
                customPreview: custom.slice(0, 150)
            });
        }

        return JSON.stringify({
            page: location.href,
            totalAssistantMessages: messages.length,
            results
        });
    })()`;

    const response = await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true
    });

    if (response.exceptionDetails) {
        throw new Error(
            response.exceptionDetails.exception?.description ||
            response.exceptionDetails.text
        );
    }

    const output = JSON.parse(response.result.value);

    await fs.writeFile(
        directory + "/message-diagnostics.json",
        JSON.stringify(output, null, 2),
        "utf8"
    );

    console.log(JSON.stringify(output, null, 2));

} finally {
    ws.close();
}