/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: '#060608',
        panel: '#0D0E13',
        surface: '#13151C',
        line: 'rgba(255, 255, 255, 0.07)',
        'line-strong': 'rgba(255, 255, 255, 0.13)',
        amber: {
          film: '#E2B354',
          dim: 'rgba(226, 179, 84, 0.14)',
        },
        review: {
          green: '#34D399',
        },
        alarm: {
          red: '#EF4444',
        },
        agent: {
          cyan: '#38BDF8',
        },
      },
      fontFamily: {
        display: [
          '"Noto Serif SC"',
          '"Songti SC"',
          'STSong',
          'Georgia',
          'serif',
        ],
        sans: [
          'Inter',
          '"PingFang SC"',
          '"HarmonyOS Sans SC"',
          'MiSans',
          '"Noto Sans SC"',
          '"Microsoft YaHei"',
          'sans-serif',
        ],
        mono: [
          '"JetBrains Mono"',
          'ui-monospace',
          'SFMono-Regular',
          'Menlo',
          'monospace',
        ],
      },
      transitionTimingFunction: {
        cinema: 'cubic-bezier(0.22, 1, 0.36, 1)',
      },
      transitionDuration: {
        cinema: '240ms',
      },
      boxShadow: {
        'cinema-card': '0 24px 64px -28px rgba(0, 0, 0, 0.92)',
        'amber-glow': '0 0 0 1px rgba(226, 179, 84, 0.32), 0 10px 32px -12px rgba(226, 179, 84, 0.42)',
        'dock': '0 20px 60px -15px rgba(0, 0, 0, 0.85), 0 0 0 1px rgba(255, 255, 255, 0.08)',
      },
    },
  },
  plugins: [],
};
