/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: '#09090B',
        panel: '#111216',
        surface: '#181920',
        line: 'rgba(255, 255, 255, 0.08)',
        'line-strong': 'rgba(255, 255, 255, 0.14)',
        amber: {
          film: '#E5A93C',
          dim: 'rgba(229, 169, 60, 0.14)',
        },
        review: {
          green: '#22C55E',
        },
        alarm: {
          red: '#EF4444',
        },
        agent: {
          cyan: '#38BDF8',
        },
      },
      fontFamily: {
        sans: [
          'Inter',
          '"PingFang SC"',
          '"Hiragino Sans GB"',
          '"Microsoft YaHei UI"',
          '"Microsoft YaHei"',
          'system-ui',
          '-apple-system',
          'sans-serif',
        ],
        mono: [
          '"JetBrains Mono"',
          '"Cascadia Mono"',
          'Consolas',
          '"SFMono-Regular"',
          'ui-monospace',
          'monospace',
        ],
      },
      transitionTimingFunction: {
        cinema: 'cubic-bezier(0.22, 1, 0.36, 1)',
      },
      transitionDuration: {
        cinema: '220ms',
      },
      boxShadow: {
        'cinema-card': '0 18px 50px -24px rgba(0, 0, 0, 0.85)',
        'amber-glow': '0 0 0 1px rgba(229, 169, 60, 0.35), 0 8px 28px -10px rgba(229, 169, 60, 0.45)',
      },
    },
  },
  plugins: [],
};
