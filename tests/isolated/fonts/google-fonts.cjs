/**
 * Google Fonts stylesheets for the isolated fixture's application build. Next.js reads them
 * through NEXT_FONT_GOOGLE_MOCKED_RESPONSES instead of requesting fonts.googleapis.com, so
 * the build needs no network. The faces use fonts already in the runner: the isolated tests
 * check data and access, not typography. Production and CI builds do not use this file. A font
 * added to src/app/layout.tsx needs its URL here, or the isolated build fails naming it.
 */
const face = (family, local) => `/* latin */
@font-face {
  font-family: '${family}';
  font-style: normal;
  font-weight: 100 900;
  font-display: swap;
  src: local('${local}');
}
`;

module.exports = {
  "https://fonts.googleapis.com/css2?family=Geist:wght@100..900&display=swap": face(
    "Geist",
    "DejaVu Sans",
  ),
  "https://fonts.googleapis.com/css2?family=Geist+Mono:wght@100..900&display=swap": face(
    "Geist Mono",
    "DejaVu Sans Mono",
  ),
};
