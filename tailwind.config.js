/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,jsx,ts,tsx}",
    "./LunaInterface.jsx",
  ],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        // extra orange shade for telemetry
        orange: {
          400: "#fb923c",
          300: "#fdba74",
        },
      },
      fontFamily: {
        mono: [
          "ui-monospace", "Cascadia Code", "Fira Code",
          "JetBrains Mono", "SF Mono", "Consolas", "monospace",
        ],
      },
    },
  },
  // Safelist dynamic color classes used with template literals
  safelist: [
    { pattern: /^(text|bg|border|shadow)-(cyan|violet|orange|red|green|blue|slate|purple|fuchsia)-(300|400|500|600|700|800|900)/ },
    { pattern: /^(text|bg|border|shadow)-(cyan|violet|orange|red|green|blue|slate|purple|fuchsia)-(300|400|500|600|700|800|900)\/(5|8|10|15|20|25|30|40|50|60|70)/ },
    "backdrop-blur-md",
    "backdrop-blur-lg",
  ],
  plugins: [],
};
