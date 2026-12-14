export interface PolicySection {
  id: string;
  title: string;
  text: string;
}

export interface StorePolicy {
  /** Ids and titles only, for listing sections without their text. */
  index: ReadonlyArray<{ id: string; title: string }>;
  getSection(id: string): PolicySection | undefined;
}

const HEADING = /^##\s+(.*?)\s*$/;
const ID_SUFFIX = /^(.*?)\s*\{#([a-z0-9][a-z0-9-]*)\}$/;

/**
 * Parses the Store policy markdown. Every `##` heading is a Policy section and
 * must carry an explicit id: `## Title {#stable-id}`. Throws on a missing or
 * duplicate id or an empty section, so a malformed policy fails at load.
 */
export function parsePolicy(markdown: string): StorePolicy {
  const sections: PolicySection[] = [];
  const seen = new Set<string>();
  let current: { id: string; title: string; lines: string[] } | null = null;

  const close = () => {
    if (!current) return;
    const text = current.lines.join("\n").trim();
    if (text === "") throw new Error(`Policy section "${current.id}" is empty`);
    sections.push({ id: current.id, title: current.title, text });
  };

  for (const line of markdown.split(/\r?\n/)) {
    const h = HEADING.exec(line);
    if (!h) {
      if (current) current.lines.push(line);
      else if (line.trim() !== "" && !line.startsWith("# ")) {
        throw new Error(`Policy text before the first section: "${line.trim()}"`);
      }
      continue;
    }
    close();
    const m = ID_SUFFIX.exec(h[1]!);
    if (!m) throw new Error(`Policy heading has no id: "${h[1]}"`);
    const [, title, id] = m as unknown as [string, string, string];
    if (seen.has(id)) {
      throw new Error(`Duplicate policy section id "${id}"`);
    }
    seen.add(id);
    current = { id, title, lines: [] };
  }
  close();

  const byId = new Map(sections.map((s) => [s.id, s]));
  return {
    index: sections.map(({ id, title }) => ({ id, title })),
    getSection: (id) => byId.get(id),
  };
}
