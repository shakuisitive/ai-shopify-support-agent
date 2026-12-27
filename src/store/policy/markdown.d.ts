/** Markdown imported as its text, as the web app's bundler is set up to do in next.config.ts. */
declare module "*.md" {
  const text: string;
  export default text;
}
