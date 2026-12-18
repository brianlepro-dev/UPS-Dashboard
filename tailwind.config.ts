import type { Config } from "tailwindcss";

/** Supply Chain dashboard — blues & greys only (Brian's palette rule). */
const config: Config = {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["var(--font-hanken)", "system-ui", "sans-serif"],
      },
      colors: {
        sc: {
          navy: "#0b2545",
          blue: "#13315c",
          mid: "#1f6fb2",
          sky: "#8db3d9",
          mist: "#e8eef5",
          grey: "#5b6770",
          rule: "#d5dce3",
        },
        ink: "#1d1a2f",
        paper: "#ffffff",
        line: "#d5dce3",
      },
    },
  },
  plugins: [],
};

export default config;
