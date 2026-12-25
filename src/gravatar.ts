/** Where Gravatar keeps the picture of an address: it is only told a hash of it. Nothing to show is an error, not a picture. */
export async function gravatarUrl(email: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(email.trim().toLowerCase()));
  const hex = [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `https://www.gravatar.com/avatar/${hex}?s=60&d=404`;
}
