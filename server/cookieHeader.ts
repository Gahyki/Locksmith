/** The values a Cookie header sends under a name, each read as better-call reads one: trimmed, unquoted, and percent-decoded when it decodes. */
export function cookieValues(cookieHeader: string | undefined, name: string) {
  return (cookieHeader ?? "").split(";").flatMap((part) => {
    const at = part.indexOf("=");
    if (at < 1 || part.slice(0, at).trim() !== name) {
      return [];
    }
    const value = part.slice(at + 1).trim();
    const raw = value.startsWith('"') ? value.slice(1, -1) : value;
    try {
      return [decodeURIComponent(raw)];
    } catch {
      return [raw];
    }
  });
}
