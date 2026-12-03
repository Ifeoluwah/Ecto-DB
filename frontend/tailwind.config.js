/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        crypt: "#0A0C0B", // page background
        panel: "#111614", // panel background
        edge: "#1F2A25", // 1px panel borders
        bone: "#ECE7DA", // primary text
        ash: "#A9B3AD", // secondary text
        dust: "#7D8A83", // muted text: 5.45:1 on crypt, 5.08:1 on panel
        ghost: "#7CF2B0", // accent
        amber: "#F2B84B", // "Inferred" badges and the Séance "flagged" preset dot
        blood: "#FF6B6B", // failures: 7.07:1 on crypt
      },
      fontFamily: {
        sans: ['"Space Grotesk"', "system-ui", "sans-serif"],
        mono: ['"IBM Plex Mono"', "ui-monospace", "monospace"],
      },
      borderRadius: {
        panel: "10px",
      },
      boxShadow: {
        glow: "0 0 0 1px #7CF2B0, 0 0 8px rgba(124, 242, 176, 0.35)",
      },
    },
  },
  plugins: [],
};
