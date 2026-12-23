export function buildGreeting(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new Error("name is required");
  }
  return `Hello, ${trimmed}!`;
}
