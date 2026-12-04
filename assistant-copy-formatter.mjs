const MARKERS = [
    /\uE210[\s\S]*?\uE211/g,
    /\uE212[\s\S]*?\uE213/g,
    /[\uE210-\uE216]/g
];

function cleanText(value) {
    let text = String(value ?? "");

    for (const pattern of MARKERS) {
        text = text.replace(pattern, "");
    }

    return text;
}

function escapeMarkdown(value) {
    return String(value ?? "")
        .replaceAll("\0", "\0N")
        .replace(/[\\`*_[\]~<>!]/g, "\\$&")
        .replace(/(^|\n)([ \t]*)(#{1,6}|>|[-+])(?=[ \t])/g, "$1$2\\$3")
        .replace(/(^|\n)([ \t]*)(\d+)([.)])(?=[ \t])/g, "$1$2$3\\$4")
        .replace(/\s+/g, " ");
}

function cleanMarkdown(value) {
    const codeBlocks = [];

    // Temporarily protect fenced code blocks.
    let text = cleanText(value).replace(
        /(`{3,})[^\n]*\n[\s\S]*?\n\1(?=\n|$)/g,
        block => {
            const index = codeBlocks.push(block) - 1;
            return `\u0001CODE${index}\u0002`;
        }
    );

    // Normalize ordinary Markdown without touching code.
    text = text
        .replace(/[ \t]+(\n?)/g, (_, newline) => newline || " ")
        .replace(/\n{3,}/g, "\n\n")
        .trim()
        .replaceAll("\0L", "")
        .replaceAll("\0N", "\0");

    // Restore the original code blocks.
    text = text.replace(
        /\u0001CODE(\d+)\u0002/g,
        (_, index) => codeBlocks[Number(index)]
    );

    return text;
}
function codeFence(value, minimum = 1) {
    const matches = [...String(value).matchAll(/`+/g)];

    return "`".repeat(
        Math.max(minimum, ...matches.map(x => x[0].length + 1))
    );
}

function inlineCode(value) {
    const text = String(value ?? "").replaceAll("\0", "\0N");
    const fence = codeFence(text);

    const padding =
        text.startsWith("`") ||
        text.endsWith("`") ||
        (text.startsWith(" ") && text.endsWith(" ") && /[^ ]/.test(text))
            ? " "
            : "";

    return `${fence}${padding}${text}${padding}${fence}`;
}

function serialize(node) {
    if (node.nodeType === 3) {
        return escapeMarkdown(node.textContent);
    }

    if (node.nodeType !== 1) return "";

    const children = () =>
        [...node.childNodes].map(serialize).join("");

    const content = () => children().trim();

    switch (node.localName) {
        case "h1":
        case "h2":
        case "h3":
        case "h4":
        case "h5":
        case "h6":
            return "#".repeat(Number(node.localName[1])) +
                " " + content() + "\n\n";

        case "p":
        case "div":
        case "section":
        case "article":
        case "figure":
        case "figcaption":
        case "summary":
            return children().trim() + "\n\n";

        case "br":
            return "\\\n";

        case "hr":
            return "\n---\n\n";

        case "strong":
        case "b":
            return `**${content()}**`;

        case "em":
        case "i":
            return `_${content()}_`;

        case "del":
        case "s":
            return `~~${content()}~~`;

        case "code":
            return node.parentElement?.localName === "pre"
                ? cleanText(node.textContent)
                : inlineCode(node.textContent);

        case "pre": {
            const text = cleanText(node.textContent);
            const fence = codeFence(text, 3);
            const language =
                node.querySelector("code")?.getAttribute("data-code-language") || "";

            return `\n${fence}${language}\n` +
                (text && !text.endsWith("\n") ? text + "\n" : text) +
                `${fence}\n\n`;
        }

        case "a": {
            const label = content();
            const href = node.getAttribute("href");

            return href ? `[${label}](<${cleanText(href)}>)` : label;
        }

        case "blockquote":
            return content().split("\n")
                .map(line => `> ${line}`)
                .join("\n") + "\n\n";

        case "ol":
        case "ul":
            return listToMarkdown(node) + "\n\n";

        case "table":
            return tableToMarkdown(node) + "\n\n";

        case "math": {
            const latex = node.querySelector(
                'annotation[encoding="application/x-tex"]'
            )?.textContent.trim();

            if (!latex) return children();

            return node.getAttribute("display") === "block"
                ? `\n$$\n${latex}\n$$\n\n`
                : `$${latex}$`;
        }

        case "annotation":
            return "";

        case "img":
            return escapeMarkdown(node.getAttribute("alt") || "");

        case "input":
            return node.type === "checkbox"
                ? node.checked ? "[x]" : "[ ]"
                : "";

        default:
            return children();
    }
}

function listToMarkdown(element, indent = "") {
    const ordered = element.localName === "ol";
    const start = ordered ? Number(element.getAttribute("start") || 1) : 1;

    return [...element.children]
        .filter(child => child.localName === "li")
        .map((item, index) => {
            const nested = [];

            const content = [...item.childNodes]
                .map(child => {
                    if (
                        child.nodeType === 1 &&
                        ["ol", "ul"].includes(child.localName)
                    ) {
                        nested.push(child);
                        return "";
                    }

                    return serialize(child);
                })
                .join("")
                .trim()
                .replace(/\n{2,}/g, "\n");

            const marker = ordered ? `${start + index}. ` : "- ";
            const continuation = indent + " ".repeat(marker.length);

            const lines = content.split("\n")
                .map((line, i) =>
                    i === 0 ? indent + marker + line : continuation + line
                )
                .join("\n");

            const children = nested
                .map(child => listToMarkdown(child, continuation))
                .join("\n");

            return children ? `${lines}\n${children}` : lines;
        })
        .join("\n");
}

function tableToMarkdown(element) {
    const rows = [...element.rows]
        .map(row => [...row.cells].map(cell =>
            [...cell.childNodes]
                .map(serialize)
                .join("")
                .trim()
                .replace(/\|/g, "\\|")
                .replace(/\n+/g, "<br>")
        ))
        .filter(row => row.length);

    if (!rows.length) return "";

    const width = Math.max(...rows.map(row => row.length));

    const normalize = row => [
        ...row,
        ...Array(width - row.length).fill("")
    ];

    const format = row => `| ${normalize(row).join(" | ")} |`;

    return [
        format(rows[0]),
        format(Array(width).fill("---")),
        ...rows.slice(1).map(format)
    ].join("\n");
}

export function formatMarkdown(root) {
    if (!root) return "";

    const clone = root.cloneNode(true);

    clone.querySelectorAll(
        "script,style,template,svg,canvas,iframe,object,embed," +
        "dialog,video,audio,[hidden],[aria-hidden=true]," +
        "[data-assistant-url-reference] [data-assistant-reference-detail]"
    ).forEach(element => element.remove());

    const allowed = new Set([
        "alt", "cite", "colspan", "datetime", "dir",
        "href", "lang", "rowspan", "start", "title"
    ]);

    clone.querySelectorAll("*").forEach(element => {
        for (const attribute of [...element.attributes]) {
            if (
                allowed.has(attribute.name) ||
                (
                    element.localName === "code" &&
                    attribute.name === "data-code-language"
                )
            ) continue;

            element.removeAttribute(attribute.name);
        }

        const href = element.getAttribute("href");

        if (
            href &&
            !href.startsWith("/") &&
            !href.startsWith("#") &&
            !href.startsWith("?") &&
            !/^(https?:|mailto:)/i.test(href)
        ) {
            element.removeAttribute("href");
        }
    });

    return cleanMarkdown(
        [...clone.childNodes].map(serialize).join("")
    );
}

export function formatAssistantCopy(root) {
    const markdown = formatMarkdown(root);

    return {
        markdown,
        text: markdown,
        html: root?.cloneNode(true).innerHTML ?? ""
    };
}