/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Hind Siliguri"', '"Noto Sans Bengali"', 'system-ui', 'Segoe UI', 'Roboto', 'sans-serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      colors: {
        ink: { 900: '#0b1d1a', 700: '#26413c', 500: '#5b756f', 300: '#a9bdb8', 100: '#e8f0ee' },
        route: { DEFAULT: '#0f766e', dark: '#115e59', light: '#ccfbf1' },
        signal: { DEFAULT: '#f59e0b', dark: '#b45309', light: '#fef3c7' },
        cream: '#faf7f0',
      },
    },
  },
  plugins: [],
};
