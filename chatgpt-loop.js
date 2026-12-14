import readline from "node:readline";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";

const CDP = "http://127.0.0.1:9222";
const sleep = ms => new Promise(r => setTimeout(r, ms));

process.stdout.setDefaultEncoding("utf8");

const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true
});

let stopped = false;
let pendingExecutionPrompt = null;
let queuedPrompt = null;

rl.on("SIGINT", () => {
    stopped = true;
    console.log("\nStopping...");
    rl.close();
});

function ask(prompt) {
    return new Promise(resolve => {
        if (stopped) return resolve(null);
        rl.question(prompt, resolve);
    });
}

function powershell(command) {
    command = "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false); $OutputEncoding = [Console]::OutputEncoding; " + command;

    const result = spawnSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", command],
        { encoding: "utf8", timeout: 10000 }
    );

    if (result.error) throw result.error;
    if (result.status !== 0)
        throw new Error(result.stderr || "PowerShell failed");

    return result.stdout.replace(/\r?\n$/, "");
}

// Connect to Edge automatically, reusing an existing CDP session.

const CDP_TIMEOUT = 30000;

async function getTargets() {
    try {
        const response = await fetch(`${CDP}/json/list`);

        if (!response.ok) return null;

        return await response.json();
    } catch {
        return null;
    }
}

function findChatGPTPage(targets) {
    return targets?.find(t => {
        if (t.type !== "page" || !t.url) return false;

        try {
            return new URL(t.url).hostname === "chatgpt.com";
        } catch {
            return false;
        }
    });
}

async function waitForCDP() {
    const started = Date.now();

    while (Date.now() - started < CDP_TIMEOUT) {
        const targets = await getTargets();

        if (targets) return targets;

        await sleep(500);
    }

    throw new Error(
        "Edge CDP did not become available within 30 seconds."
    );
}

let targets = await getTargets();

if (!targets) {
    console.log("[Starting Microsoft Edge InPrivate...]");

    const profile = "D:\\ai-cli\\edge-cdp-profile";

    const command = `
        $candidates = @(
            "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
            "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
            "$env:LOCALAPPDATA/Microsoft/Edge/Application/msedge.exe"
        )

        $edge = $candidates |
            Where-Object { Test-Path $_ } |
            Select-Object -First 1

        if (!$edge) {
            throw "Microsoft Edge executable not found."
        }

        Start-Process -FilePath $edge -ArgumentList @(
            "--inprivate",
            "--remote-debugging-address=127.0.0.1",
            "--remote-debugging-port=9222",
            "--user-data-dir=${profile}",
            "--no-first-run",
            "https://chatgpt.com"
        )
    `;

    powershell(command);

    console.log("[Waiting for Edge CDP...]");

    targets = await waitForCDP();
}

let page = findChatGPTPage(targets);

if (!page) {
    console.log("[Opening ChatGPT tab...]");

    const response = await fetch(
        `${CDP}/json/new?${encodeURIComponent("https://chatgpt.com")}`,
        { method: "PUT" }
    );

    if (!response.ok) {
        throw new Error("Could not open ChatGPT tab through CDP.");
    }

    const started = Date.now();

    while (Date.now() - started < CDP_TIMEOUT) {
        targets = await getTargets();
        page = findChatGPTPage(targets);

        if (page) break;

        await sleep(500);
    }
}

if (!page) {
    throw new Error("ChatGPT tab not found.");
}

console.log("[Connected to ChatGPT through Edge CDP]");

const ws = new WebSocket(page.webSocketDebuggerUrl);

await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
});
let nextId = 0;
const pending = new Map();

ws.onmessage = event => {
    const msg = JSON.parse(event.data);

    if (!msg.id) return;

    const p = pending.get(msg.id);
    if (!p) return;

    pending.delete(msg.id);

    msg.error
        ? p.reject(msg.error)
        : p.resolve(msg.result);
};

function send(method, params = {}) {
    const id = ++nextId;

    return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });

        ws.send(JSON.stringify({ id, method, params }));

        const timer = setTimeout(() => {
            if (pending.has(id)) {
                pending.delete(id);
                reject(new Error(`CDP timeout: ${method}`));
            }
        }, 20000);

        const originalResolve = resolve;
        const originalReject = reject;

        pending.set(id, {
            resolve: value => {
                clearTimeout(timer);
                originalResolve(value);
            },
            reject: error => {
                clearTimeout(timer);
                originalReject(error);
            }
        });
    });
}

async function evaluate(expression) {
    const result = await send("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true
    });

    if (result.exceptionDetails)
        throw new Error(result.exceptionDetails.text);

    return result.result.value;
}

async function waitForComposer() {
    console.log("[Connecting to ChatGPT...]");

    while (!stopped) {
        const found = await evaluate(
            `!!document.querySelector('textarea[placeholder="Ask ChatGPT"]')`
        );

        if (found) return;

        await sleep(500);
    }
}

async function submitPrompt(prompt) {
    const encoded = JSON.stringify(prompt);

    await evaluate(`(() => {
        const el = document.querySelector(
            'textarea[placeholder="Ask ChatGPT"]'
        );

        if (!el) throw new Error("Composer not found");

        el.focus();

        const setter = Object.getOwnPropertyDescriptor(
            HTMLTextAreaElement.prototype, "value"
        ).set;

        setter.call(el, ${encoded});

        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));

        return true;
    })()`);

    await sleep(300);

    await send("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "Enter",
        code: "Enter",
        windowsVirtualKeyCode: 13
    });

    await send("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: "Enter",
        code: "Enter",
        windowsVirtualKeyCode: 13
    });
}

async function getState() {
    return evaluate(`(() => {
        const messages = [
            ...document.querySelectorAll(
                'li[data-message-role="assistant"]'
            )
        ];

        const latest = messages.at(-1);

        const root = latest?.querySelector(
            "[data-assistant-markdown-root]"
        );

        const section = root?.querySelector(
            'section[aria-label="DIL content"]'
        );

        return {
            responseCount: messages.length,
            text: section?.innerText || root?.innerText || "",
            complete: latest?.hasAttribute(
                "data-message-complete"
            ) || false,
            generating: [...document.querySelectorAll("button")]
                .some(b => /stop generating/i.test(
                    b.getAttribute("aria-label") || ""
                )),
            composer: !!document.querySelector(
                'textarea[placeholder="Ask ChatGPT"]'
            )
        };
    })()`);
}
async function waitForResponse(previousCount) {
    let lastText = "";
    let stableSince = Date.now();

    console.log("[Waiting for response...]");

    while (!stopped) {
        await sleep(500);

        const state = await getState();

        if (
            state.responseCount > previousCount &&
            state.text.trim()
        ) {
            if (state.text !== lastText) {
                lastText = state.text;
                stableSince = Date.now();
            }

            if (
                state.complete &&
                !state.generating &&
                Date.now() - stableSince >= 1000
            ) {
                return true;
            }
        }

        if (!state.composer)
            throw new Error("ChatGPT composer unavailable");
    }

    return false;
}
async function clickCopyButton() {
    const rect = await evaluate(`(() => {
        const buttons = [
            ...document.querySelectorAll(
                'button[aria-label="Copy response"]'
            )
        ];

        const button = buttons.at(-1);

        if (!button) return null;

        button.scrollIntoView({
            behavior: "instant",
            block: "center"
        });

        const r = button.getBoundingClientRect();

        return {
            x: r.x + r.width / 2,
            y: r.y + r.height / 2
        };
    })()`);

    if (!rect)
        throw new Error("Copy response button not found");

    await sleep(200);

    await send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: rect.x,
        y: rect.y
    });

    await send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: rect.x,
        y: rect.y,
        button: "left",
        clickCount: 1
    });

    await send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: rect.x,
        y: rect.y,
        button: "left",
        clickCount: 1
    });
}

async function copyLatestResponse() {
    const expression = "(" + function() {
        const messages = [
            ...document.querySelectorAll(
                'li[data-message-role="assistant"]'
            )
        ];

        const latest = messages.at(-1);

        if (!latest)
            throw new Error("Assistant message not found");

        if (!latest.hasAttribute("data-message-complete"))
            throw new Error("Response incomplete");

        const section = latest.querySelector(
            '[data-assistant-markdown-root] section[aria-label="DIL content"]'
        );

        if (!section)
            throw new Error("Content section not found");

        function render(el) {
            if (el.nodeType === Node.TEXT_NODE)
                return el.textContent;

            if (el.nodeType !== Node.ELEMENT_NODE)
                return "";

            const tag = el.tagName.toLowerCase();

            if (tag === "pre") {
                const code = el.querySelector("code");
                const language =
                    code?.getAttribute("data-code-language") || "";
                const source = code?.innerText || el.innerText;

                return "\n" + String.fromCharCode(96,96,96) +
                    language + "\n" +
                    source.replace(/\n+$/, "") +
                    "\n" + String.fromCharCode(96,96,96) + "\n";
            }

            if (tag === "br") return "\n";

            if (tag === "code")
                return "`" + el.textContent + "`";

            const children = [...el.childNodes]
                .map(render).join("");

            switch (tag) {
                case "strong":
                case "b":
                    return "**" + children + "**";
                case "em":
                case "i":
                    return "*" + children + "*";
                case "del":
                    return "~~" + children + "~~";
                case "a": {
                    const href = el.getAttribute("href");
                    return href ? "[" + children + "](" + href + ")" : children;
                }
                case "h1":
                case "h2":
                case "h3":
                case "h4":
                case "h5":
                case "h6":
                    return "\n" + "#".repeat(Number(tag[1])) +
                        " " + children.trim() + "\n";
                case "li":
                    return "- " + children.trim() + "\n";
                case "p":
                    return children.trim() + "\n\n";
                case "blockquote":
                    return children.trim().split("\n")
                        .map(x => "> " + x).join("\n") + "\n\n";
                case "ul":
                case "ol":
                    return "\n" + children + "\n";
                default:
                    return children;
            }
        }

                return [...section.children]
            .map(render)
            .join("")
            .replace(/(?:^|\n)\s*(?:sh|bash|powershell|javascript|python|json)\s*(?=\n```)/gi, "")
            .trim();
    }.toString() + ")()";

    const response = await evaluate(expression);

    if (typeof response !== "string" || !response.trim())
        throw new Error("Markdown extraction returned empty response");

    return response;
}

try {
    await waitForComposer();

    console.log("\n==================================");
    console.log("       ChatGPT CLI - CDP");
    console.log("==================================");
    console.log("Type your prompt and press Enter.");
    console.log("Ctrl+C to exit.\n");

    while (!stopped) {
        let prompt;

        if (queuedPrompt !== null) {
            prompt = queuedPrompt;
            queuedPrompt = null;
            console.log("[Sending prepared execution-result prompt...]");
        } else {
            prompt = await ask("You: ");
        }

        if (stopped || prompt === null)
            break;

        if (!prompt.trim())
            continue;

        try {
            const before = await getState();

            console.log("[Sending...]");

            await submitPrompt(prompt);

            const completed = await waitForResponse(
                before.responseCount
            );

            if (!completed) break;

            console.log("[Extracting formatted response...]");

            const response = await copyLatestResponse();

            console.log("\n========== CHATGPT ==========\n");
            console.log(response);
            console.log("\n=============================\n");

            // Extract the first complete fenced code block,
            // including any nested Markdown code fences.
            const lines = response.split(/\r?\n/);
            let firstBlock = null;
            let openingIndex = -1;
            let fenceChar = "";
            let fenceLength = 0;
            let nestedDepth = 0;
            let closingIndex = -1;

            for (let i = 0; i < lines.length; i++) {
                const match = lines[i].match(
                    /^\s*(`{3,}|~{3,})(.*)$/
                );

                if (!match) continue;

                const fence = match[1];
                const info = match[2].trim();

                if (openingIndex === -1) {
                    openingIndex = i;
                    fenceChar = fence[0];
                    fenceLength = fence.length;
                    continue;
                }

                if (
                    fence[0] !== fenceChar ||
                    fence.length < fenceLength
                ) {
                    continue;
                }

                if (info.length > 0) {
                    nestedDepth++;
                } else if (nestedDepth > 0) {
                    nestedDepth--;
                } else {
                    closingIndex = i;
                    break;
                }
            }

            if (openingIndex !== -1 && closingIndex !== -1) {
                firstBlock = {
                    content: lines
                        .slice(openingIndex + 1, closingIndex)
                        .join("\n")
                };
            }

            if (firstBlock) {
                console.log("\n========== FIRST CODE BLOCK ==========\n");
                console.log(firstBlock.content);
                console.log("\n======================================\n");

                // Automatically execute without confirmation.
                if (true) {
                    console.log("\n========== COMMAND EXECUTION ==========\n");

                    const platform = process.platform;

                    const candidates = platform === "win32"
                        ? ["pwsh.exe", "powershell.exe"]
                        : platform === "darwin"
                            ? ["/bin/zsh", "/bin/bash", "/bin/sh"]
                            : [
                                process.env.SHELL,
                                "/bin/bash",
                                "/bin/ash",
                                "/bin/dash",
                                "/bin/sh",
                                "/usr/bin/bash"
                              ].filter(Boolean);

                    let shell = null;

                    for (const candidate of candidates) {
                        const probeArgs = platform === "win32"
                            ? [
                                "-NoProfile",
                                "-NonInteractive",
                                "-Command",
                                "exit 0"
                              ]
                            : ["-c", "exit 0"];

                        const probe = spawnSync(
                            candidate,
                            probeArgs,
                            {
                                encoding: "utf8",
                                timeout: 5000,
                                windowsHide: true
                            }
                        );

                        if (!probe.error && probe.status === 0) {
                            shell = candidate;
                            break;
                        }
                    }

                    if (!shell) {
                        console.log("[ERROR] No compatible shell found.");
                    } else {
                        const args = platform === "win32"
                            ? [
                                "-NoProfile",
                                "-NonInteractive",
                                "-Command",
                                firstBlock.content
                              ]
                            : ["-c", firstBlock.content];

                        console.log("[Shell] " + shell);
                        console.log("[Timeout] 60 seconds");
                        console.log("[Executing...]\n");

                        const result = spawnSync(shell, args, {
                            encoding: "utf8",
                            maxBuffer: 50 * 1024 * 1024,
                            timeout: 60000,
                            env: process.env,
                            windowsHide: true
                        });

                        const stdout = result.stdout || "";
                        const stderr = result.stderr || "";

                        pendingExecutionPrompt = [
                            "The following is the result of executing your previous code block.",
                            "Please analyze it and suggest the appropriate next step.",
                            "",
                            `Exit code: ${result.status === null ? "unknown" : result.status}`,
                            result.error?.code === "ETIMEDOUT"
                                ? "Status: COMMAND TIMED OUT."
                                : result.error
                                    ? `Execution error: ${result.error.message}`
                                    : "Status: Execution finished.",
                            "",
                            "STDOUT:",
                            stdout || "(empty)",
                            "",
                            "STDERR:",
                            stderr || "(empty)"
                        ].join("\n");

                        if (stdout) {
                            console.log("========== STDOUT ==========\n");
                            console.log(stdout);
                        }

                        if (stderr) {
                            console.log("========== STDERR ==========\n");
                            console.log(stderr);
                        }

                        if (result.error?.code === "ETIMEDOUT") {
                            console.log(
                                "\n[COMMAND TIMED OUT] Execution exceeded 60 seconds."
                            );
                            console.log(
                                "[STATUS] The command process was terminated."
                            );
                        } else if (result.error) {
                            console.log(
                                "\n[EXECUTION ERROR] " + result.error.message
                            );
                        } else {
                            console.log(
                                "\n[EXIT CODE] " + result.status
                            );

                            console.log(
                                result.status === 0
                                    ? "[STATUS] Execution completed successfully."
                                    : "[STATUS] Command failed."
                            );
                        }
                    }
                } else {
                    console.log("\n[SKIPPED] Command execution not approved.");
                }

                console.log("\n=======================================\n");

                if (pendingExecutionPrompt !== null) {
                    console.log("\n========== READY-TO-SEND PROMPT ==========\n");
                    console.log(pendingExecutionPrompt);
                    console.log("\n==========================================\n");

                    const choice = await ask(
                        "Press Enter to send this prompt, or type N to skip: "
                    );

                    if (choice === "") {
                        queuedPrompt = pendingExecutionPrompt;
                        console.log("\n[Prompt queued for ChatGPT.]\n");
                    } else {
                        console.log("\n[Follow-up skipped.]\n");
                    }

                    pendingExecutionPrompt = null;
                }
            }

        } catch (error) {
            console.error("\n[Error]", error.message);
            console.log("[You can try another prompt.]\n");
        }
    }

} finally {
    ws.close();
    rl.close();
    console.log("Goodbye!");
}
