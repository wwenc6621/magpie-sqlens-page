/**
 * SQL 编辑器封装。
 *
 * 使用 CodeMirror 6，主题颜色直接引用页面 CSS 变量，因此跟随 magpie
 * 的深浅色变化；方言按当前连接类型切换，并保留 Cmd/Ctrl+Enter 执行。
 */

import { basicSetup } from "codemirror";
import { EditorView } from "@codemirror/view";
import { EditorState, Compartment } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { indentWithTab } from "@codemirror/commands";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { sql, MySQL, PostgreSQL, MSSQL, SQLite, MariaSQL, StandardSQL } from "@codemirror/lang-sql";

const DIALECTS = {
  mysql: MySQL,
  mariadb: MariaSQL,
  postgresql: PostgreSQL,
  mssql: MSSQL,
  sqlite: SQLite,
};

const highlight = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--accent)", fontWeight: "600" },
  { tag: [tags.string, tags.special(tags.string)], color: "var(--green)" },
  { tag: [tags.number, tags.bool, tags.null], color: "var(--blue)" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: "var(--muted)", fontStyle: "italic" },
  { tag: [tags.operator, tags.punctuation], color: "var(--fg-2)" },
  { tag: [tags.typeName, tags.className], color: "var(--amber)" },
  { tag: [tags.name, tags.propertyName], color: "var(--fg)" },
]);

const baseTheme = EditorView.theme({
  "&": {
    height: "100%",
    color: "var(--fg)",
    backgroundColor: "var(--bg)",
    fontSize: "11.8px",
  },
  ".cm-content": {
    fontFamily: "var(--mono)",
    padding: "10px 0 24px",
    caretColor: "var(--accent)",
  },
  ".cm-line": { padding: "0 12px" },
  ".cm-gutters": {
    backgroundColor: "var(--bg)",
    color: "var(--faint)",
    border: "none",
    borderRight: "1px solid var(--line-2)",
    fontFamily: "var(--mono)",
    fontSize: "10px",
  },
  ".cm-activeLine": { backgroundColor: "color-mix(in srgb, var(--fg) 4%, transparent)" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--fg-2)" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection": {
    backgroundColor: "color-mix(in srgb, var(--accent) 23%, transparent)",
  },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent)" },
  ".cm-tooltip": {
    backgroundColor: "var(--card)",
    border: "1px solid var(--line)",
    borderRadius: "8px",
    boxShadow: "var(--shadow)",
    color: "var(--fg)",
  },
  ".cm-tooltip-autocomplete ul li[aria-selected]": {
    backgroundColor: "var(--accent-soft)",
    color: "var(--fg)",
  },
  ".cm-panels": { backgroundColor: "var(--card)", color: "var(--fg)" },
  ".cm-searchMatch": { backgroundColor: "color-mix(in srgb, var(--amber) 30%, transparent)" },
});

/** 粗略格式化 SQL：换行关键子句、压缩多余空白并统一关键字大小写。 */
function formatSql(input) {
  const major = ["SELECT", "FROM", "WHERE", "GROUP BY", "ORDER BY", "HAVING", "LIMIT", "OFFSET", "UNION", "UNION ALL", "JOIN", "LEFT JOIN", "RIGHT JOIN", "INNER JOIN", "OUTER JOIN", "ON", "SET", "VALUES", "RETURNING"];
  let text = String(input || "").replace(/\s+/g, " ").trim();
  if (!text) { return ""; }
  text = text.replace(/\s*\b(select|from|where|group by|order by|having|limit|offset|union all|union|left join|right join|inner join|outer join|join|on|set|values|returning)\b\s*/gi, match => `\n${match.trim().toUpperCase()} `);
  const lines = text.split("\n").map(line => line.trim()).filter(Boolean);
  const output = [];
  let indent = 0;
  for (const line of lines) {
    const upper = line.toUpperCase();
    if (/^(FROM|WHERE|GROUP BY|ORDER BY|HAVING|LIMIT|OFFSET|UNION|UNION ALL|SET|VALUES|RETURNING)\b/.test(upper)) {
      indent = 0;
    }
    if (/^(LEFT JOIN|RIGHT JOIN|INNER JOIN|OUTER JOIN|JOIN)\b/.test(upper)) {
      indent = 1;
    }
    if (/^ON\b/.test(upper)) { indent = 2; }
    output.push(`${"  ".repeat(indent)}${line}`);
    if (/^(SELECT|FROM|WHERE|GROUP BY|ORDER BY|HAVING|SET|VALUES)\b/.test(upper)) { indent = 1; }
  }
  return output.join("\n") + (/;\s*$/.test(output.join("\n")) ? "" : ";");
}

/**
 * 创建编辑器。
 *
 * @param {{
 *   parent: HTMLElement,
 *   initial?: string,
 *   onChange?: (value:string)=>void,
 *   onCursor?: (line:number, column:number)=>void,
 *   onRun?: ()=>void,
 * }} options
 */
export function createEditor(options) {
  const dialect = new Compartment();
  let changeTimer = 0;

  const updateListener = EditorView.updateListener.of(update => {
    if (update.docChanged) {
      clearTimeout(changeTimer);
      changeTimer = setTimeout(() => options.onChange?.(update.state.doc.toString()), 180);
    }
    if (update.selectionSet || update.docChanged) {
      const pos = update.state.selection.main.head;
      const line = update.state.doc.lineAt(pos);
      options.onCursor?.(line.number, pos - line.from + 1);
    }
  });

  const runKey = keymap.of([
    {
      key: "Mod-Enter",
      run: () => {
        options.onRun?.();
        return true;
      },
    },
    indentWithTab,
  ]);

  const view = new EditorView({
    parent: options.parent,
    state: EditorState.create({
      doc: options.initial || "SELECT 1;",
      extensions: [
        basicSetup,
        dialect.of(sql({ dialect: StandardSQL })),
        baseTheme,
        syntaxHighlighting(highlight),
        updateListener,
        runKey,
        EditorView.lineWrapping,
      ],
    }),
  });

  /** 读取当前 SQL 文本。 */
  function getValue() {
    return view.state.doc.toString();
  }

  /** 替换全部文本，并保留撤销栈。 */
  function setValue(text, focus = false) {
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: String(text || "") },
    });
    if (focus) { view.focus(); }
  }

  /** 在当前光标处插入文本；空编辑器直接替换。 */
  function insert(text) {
    const value = String(text || "").trim();
    if (!value) { return; }
    if (!getValue().trim()) {
      setValue(value, true);
      return;
    }
    const pos = view.state.selection.main.head;
    const prefix = view.state.doc.lineAt(pos).text.trim() ? "\n" : "";
    view.dispatch({
      changes: { from: pos, insert: `${prefix}${value}\n` },
      selection: { anchor: pos + prefix.length + value.length + 1 },
    });
    view.focus();
  }

  /** 按连接类型切换 SQL 方言。 */
  function setDialect(type) {
    const selected = DIALECTS[String(type || "").toLowerCase()] || StandardSQL;
    view.dispatch({ effects: dialect.reconfigure(sql({ dialect: selected })) });
  }

  /** 整理当前 SQL 的缩进与关键字。 */
  function format() {
    const next = formatSql(getValue());
    if (next && next !== getValue()) { setValue(next, true); }
  }

  return { view, getValue, setValue, insert, setDialect, format, focus: () => view.focus() };
}
