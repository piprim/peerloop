// Site that renders ../docs/functional in place. Written by peerdoc.
// The documentation stays plain Markdown: nothing here requires a change in the sheets.

/** @type {import('@docusaurus/types').Config} */
const config = {
  title: "peerloop",
  // Where the site is served. The defaults suit a local look; a published
  // site sets both (github-pages.yml does it for GitHub Pages).
  url: process.env.DOCS_URL || "http://localhost",
  baseUrl: process.env.DOCS_BASE_URL || "/",
  onBrokenLinks: "throw",
  i18n: { defaultLocale: "en", locales: ["en"] },
  markdown: {
    // Plain Markdown, not MDX: "<" and "{" in a sheet are text.
    format: "md",
    mermaid: true,
    hooks: { onBrokenMarkdownLinks: "throw" },
  },
  themes: ["@docusaurus/theme-mermaid"],
  clientModules: ["./src/d3-transition.js"],
  presets: [
    [
      "classic",
      {
        docs: {
          path: "../docs/functional",
          routeBasePath: "/",
          sidebarPath: "./sidebars.js",
        },
        blog: false,
      },
    ],
  ],
  themeConfig: { navbar: { title: "peerloop" } },
};

export default config;
