import defaultColors from "tailwindcss/colors";

/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        crypt: "#09090B", // page background
        panel: "#111114", // card surface (with border-white/[0.08] and an inset top highlight, see .panel)
        well: "#0C0C0E", // recessed wells inside cards
        edge: "#1D1D20", // hairline inner borders and dividers (≈ white/5 on a card)
        bone: "#F4F4F5", // primary text and values (zinc-100)
        ash: "#A1A1AA", // labels and secondary text (zinc-400)
        dust: "#8A8A93", // muted text (zinc, lighter than zinc-500 to keep 4.5:1): 5.6:1 on panel
        ghost: "#7CF2B0", // accent
        // "Inferred" badges and the Séance "flagged" preset dot use plain `amber` (#F2B84B). Tailwind's own
        // amber shades stay available (amber-300, amber-500/10, ...): a bare string here would replace them.
        amber: { ...defaultColors.amber, DEFAULT: "#F2B84B" },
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
