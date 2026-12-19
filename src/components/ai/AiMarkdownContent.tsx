import React from "react";
import { sanitizeLatexAndMathFormatting } from "../../lib/gemini/latexSanitizer";

export function renderInlineTokens(text: string): React.ReactNode[] {
  if (!text) return [];

  const tokenRegex = /(\*\*[\s\S]*?\*\*|__[\s\S]*?__|\`[^\`]+?\`|\*[^*]+?\*)/g;
  const parts = text.split(tokenRegex);

  return parts.map((part, index) => {
    if (!part) return null;

    if (
      (part.startsWith("**") && part.endsWith("**") && part.length >= 4) ||
      (part.startsWith("__") && part.endsWith("__") && part.length >= 4)
    ) {
      const boldContent = part.slice(2, -2);
      return (
        <strong
          key={index}
          className="font-bold text-slate-900 dark:text-white tracking-wide break-words [overflow-wrap:anywhere] [word-break:break-word]"
        >
          {boldContent}
        </strong>
      );
    }

    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      const codeContent = part.slice(1, -1);
      return (
        <code
          key={index}
          className="px-1.5 py-0.5 mx-0.5 rounded-md text-[11px] font-mono font-bold bg-indigo-50 dark:bg-white/[0.06] text-indigo-700 dark:text-indigo-300 border border-indigo-200/80 dark:border-white/10 break-words [overflow-wrap:anywhere] [word-break:break-word]"
        >
          {codeContent}
        </code>
      );
    }

    if (part.startsWith("*") && part.endsWith("*") && part.length >= 2) {
      const italicContent = part.slice(1, -1);
      return (
        <em key={index} className="italic text-slate-600 dark:text-slate-300 break-words [overflow-wrap:anywhere] [word-break:break-word]">
          {italicContent}
        </em>
      );
    }

    return (
      <span key={index} className="break-words [overflow-wrap:anywhere] [word-break:break-word]">
        {part}
      </span>
    );
  });
}

export const MarkdownContent = React.memo(function MarkdownContent({
  text,
  isStreaming = false,
}: {
  text: string;
  isStreaming?: boolean;
}) {
  if (!text) {
    return null;
  }

  const cleanText = sanitizeLatexAndMathFormatting(
    text
      .replace(/<thought>[\s\S]*?<\/thought>/g, "")
      .replace(/<thought>[\s\S]*$/g, "")
      .replace(/```action[\s\S]*?```/g, "")
      .replace(/```action[\s\S]*$/g, "")
      .trim()
  );

  if (!cleanText) {
    return null;
  }

  const lines = cleanText.split("\n");
  const renderedElements: React.ReactNode[] = [];

  let currentListItems: React.ReactNode[] = [];
  let currentTableLines: string[] = [];

  const flushList = (keySuffix: number) => {
    if (currentListItems.length > 0) {
      renderedElements.push(
        <ul key={`list-${keySuffix}`} className="my-2.5 space-y-1.5">
          {currentListItems}
        </ul>
      );
      currentListItems = [];
    }
  };

  const flushTable = (keySuffix: number) => {
    if (currentTableLines.length > 0) {
      const rawRows = currentTableLines.map((l) =>
        l
          .trim()
          .replace(/^\||\|$/g, "")
          .split("|")
          .map((c) => c.trim())
      );
      if (rawRows.length > 0) {
        const header = rawRows[0];
        const isSeparator =
          rawRows.length > 1 &&
          rawRows[1].every((cell) => /^:?-+:?$/.test(cell.trim()));
        const body = isSeparator ? rawRows.slice(2) : rawRows.slice(1);

        renderedElements.push(
          <div
            key={`table-wrapper-${keySuffix}`}
            className="my-3 overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700/60 bg-white dark:bg-slate-900/90 shadow-sm dark:shadow-lg"
          >
            <table className="w-full text-left text-xs border-collapse">
              {header && (
                <thead>
                  <tr className="bg-slate-100/90 dark:bg-slate-800/90 text-indigo-700 dark:text-indigo-300 border-b border-slate-200 dark:border-slate-700/70 font-bold uppercase tracking-wider text-[10px]">
                    {header.map((col, cIdx) => (
                      <th
                        key={cIdx}
                        className="px-3.5 py-2.5 border-r last:border-r-0 border-slate-200 dark:border-slate-700/60 font-black"
                      >
                        {renderInlineTokens(col)}
                      </th>
                    ))}
                  </tr>
                </thead>
              )}
              <tbody className="divide-y divide-slate-200/80 dark:divide-slate-800/80">
                {body.map((row, rIdx) => (
                  <tr
                    key={rIdx}
                    className={`transition-colors hover:bg-indigo-50/50 dark:hover:bg-slate-800/50 ${
                      rIdx % 2 === 0
                        ? "bg-white dark:bg-slate-900/40"
                        : "bg-slate-50/70 dark:bg-slate-800/25"
                    }`}
                  >
                    {row.map((cell, cIdx) => (
                      <td
                        key={cIdx}
                        className="px-3.5 py-2 text-slate-700 dark:text-slate-200 border-r last:border-r-0 border-slate-200/70 dark:border-slate-800/60 font-medium"
                      >
                        {renderInlineTokens(cell)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
      currentTableLines = [];
    }
  };

  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    const isLastLine = idx === lines.length - 1;

    if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
      flushList(idx);
      currentTableLines.push(trimmed);
      return;
    } else {
      flushTable(idx);
    }

    if (!trimmed) {
      flushList(idx);
      renderedElements.push(<div key={`spacer-${idx}`} className="h-1.5" />);
      return;
    }

    if (trimmed === "---" || trimmed === "***") {
      flushList(idx);
      renderedElements.push(
        <hr
          key={`hr-${idx}`}
          className="my-3 border-slate-200 dark:border-slate-700/60"
        />
      );
      return;
    }

    if (trimmed.startsWith("#")) {
      flushList(idx);
      const level = (trimmed.match(/^#+/) || ["#"])[0].length;
      const content = trimmed.replace(/^#+\s*/, "");

      if (level <= 2) {
        renderedElements.push(
          <h3
            key={`h-${idx}`}
            className="text-sm sm:text-base font-black text-indigo-700 dark:text-indigo-300 mt-3 mb-1.5 flex items-center gap-2"
          >
            <span className="w-1.5 h-4 rounded-full bg-gradient-to-b from-indigo-500 to-purple-500" />
            {renderInlineTokens(content)}
            {isLastLine && isStreaming && (
              <span className="inline-block w-1.5 h-3.5 ml-1 bg-indigo-500 dark:bg-indigo-400 animate-pulse rounded-sm align-middle" />
            )}
          </h3>
        );
      } else {
        renderedElements.push(
          <h4
            key={`h-${idx}`}
            className="text-xs sm:text-sm font-extrabold text-indigo-600 dark:text-indigo-400 mt-2.5 mb-1 flex items-center gap-1.5"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 dark:bg-indigo-400" />
            {renderInlineTokens(content)}
            {isLastLine && isStreaming && (
              <span className="inline-block w-1.5 h-3.5 ml-1 bg-indigo-500 dark:bg-indigo-400 animate-pulse rounded-sm align-middle" />
            )}
          </h4>
        );
      }
      return;
    }

    const bulletMatch = trimmed.match(/^([-*•])\s+(.*)/);
    if (bulletMatch) {
      const bulletContent = bulletMatch[2];
      currentListItems.push(
        <li
          key={`li-${idx}`}
          className="flex items-start gap-2.5 text-xs sm:text-sm leading-relaxed text-slate-700 dark:text-slate-200"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 dark:bg-indigo-400 mt-2 shrink-0 shadow-sm shadow-indigo-400/50" />
          <div className="flex-1 min-w-0">
            {renderInlineTokens(bulletContent)}
            {isLastLine && isStreaming && (
              <span className="inline-block w-1.5 h-3.5 ml-1 bg-indigo-500 dark:bg-indigo-400 animate-pulse rounded-sm align-middle" />
            )}
          </div>
        </li>
      );
      return;
    }

    const numberMatch = trimmed.match(/^(\d+)\.\s+(.*)/);
    if (numberMatch) {
      const num = numberMatch[1];
      const numContent = numberMatch[2];
      currentListItems.push(
        <li
          key={`num-li-${idx}`}
          className="flex items-start gap-2.5 text-xs sm:text-sm leading-relaxed text-slate-700 dark:text-slate-200"
        >
          <span className="text-[11px] font-mono font-extrabold text-indigo-600 dark:text-indigo-400 mt-0.5 w-4 shrink-0">
            {num}.
          </span>
          <div className="flex-1 min-w-0">
            {renderInlineTokens(numContent)}
            {isLastLine && isStreaming && (
              <span className="inline-block w-1.5 h-3.5 ml-1 bg-indigo-500 dark:bg-indigo-400 animate-pulse rounded-sm align-middle" />
            )}
          </div>
        </li>
      );
      return;
    }

    flushList(idx);
    renderedElements.push(
      <p
        key={`p-${idx}`}
        className="text-xs sm:text-sm leading-relaxed text-slate-700 dark:text-slate-200 my-1 break-words [overflow-wrap:anywhere] [word-break:break-word]"
      >
        {renderInlineTokens(line)}
        {isLastLine && isStreaming && (
          <span className="inline-block w-1.5 h-3.5 ml-1 bg-indigo-500 dark:bg-indigo-400 animate-pulse rounded-sm align-middle" />
        )}
      </p>
    );
  });

  flushList(lines.length);
  flushTable(lines.length);

  return <div className="space-y-1 break-words [overflow-wrap:anywhere] [word-break:break-word] min-w-0 max-w-full w-full">{renderedElements}</div>;
});
