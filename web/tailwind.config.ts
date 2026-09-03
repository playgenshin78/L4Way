import type { Config } from "tailwindcss";
import animate from "tailwindcss-animate";

/**
 * 组件只允许使用这里的语义名（text-body / shadow-raised / p-card …），
 * 不要在 features 里写裸的 text-xs、rounded-xl 数值或十六进制颜色。
 * 需要新的值时，先在 index.css 的 Layer 2 加 token，再在这里暴露成语义名。
 */
export default {
  darkMode: ["class"],
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
          ink: "hsl(var(--accent-ink))",
          soft: "hsl(var(--accent-soft))",
          line: "hsl(var(--accent-line))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
        success: {
          DEFAULT: "hsl(var(--success))",
          foreground: "hsl(var(--success-foreground))",
        },
        warning: {
          DEFAULT: "hsl(var(--warning))",
          foreground: "hsl(var(--warning-foreground))",
        },
        /* 状态三件套：surface 当底、ink 当字、line 当描边，各自独立取值 */
        ok: {
          surface: "hsl(var(--status-ok-surface))",
          ink: "hsl(var(--status-ok-ink))",
          line: "hsl(var(--status-ok-line))",
        },
        warn: {
          surface: "hsl(var(--status-warn-surface))",
          ink: "hsl(var(--status-warn-ink))",
          line: "hsl(var(--status-warn-line))",
        },
        danger: {
          surface: "hsl(var(--status-danger-surface))",
          ink: "hsl(var(--status-danger-ink))",
          line: "hsl(var(--status-danger-line))",
        },
        info: {
          surface: "hsl(var(--status-info-surface))",
          ink: "hsl(var(--status-info-ink))",
          line: "hsl(var(--status-info-line))",
        },
        /* 浮层遮罩：深浅各有自己的值，不从 foreground 兑 */
        scrim: "hsl(var(--scrim) / var(--scrim-alpha))",
        surface: {
          page: "hsl(var(--surface-page))",
          raised: "hsl(var(--surface-raised))",
          sunken: "hsl(var(--surface-sunken))",
          overlay: "hsl(var(--surface-overlay))",
        },
      },

      /* 字号比例：每档自带行高、字重、字距，用的时候不再另外指定 */
      fontSize: {
        display: ["1.875rem", { lineHeight: "1.2", fontWeight: "700", letterSpacing: "-0.022em" }],
        metric: ["1.75rem", { lineHeight: "1.15", fontWeight: "600", letterSpacing: "-0.02em" }],
        title: ["1.375rem", { lineHeight: "1.32", fontWeight: "600", letterSpacing: "-0.016em" }],
        heading: ["1.0625rem", { lineHeight: "1.45", fontWeight: "600", letterSpacing: "-0.008em" }],
        body: ["0.9375rem", { lineHeight: "1.6" }],
        "body-sm": ["0.84375rem", { lineHeight: "1.55" }],
        label: ["0.75rem", { lineHeight: "1.4", fontWeight: "500", letterSpacing: "0.03em" }],
        data: ["0.8125rem", { lineHeight: "1.5" }],
      },

      /* 布局节奏：区块 24 / 卡片 20 / 字段 12 / 行内 8 */
      spacing: {
        section: "1.5rem",
        card: "1.25rem",
        field: "0.75rem",
        inline: "0.5rem",
      },

      /* 圆角全部从 --radius 派生，改一个值整套跟着动 */
      borderRadius: {
        sm: "calc(var(--radius) - 3px)",
        md: "calc(var(--radius) - 2px)",
        lg: "var(--radius)",
        xl: "calc(var(--radius) + 2px)",
        "2xl": "calc(var(--radius) + 6px)",
      },

      fontFamily: {
        sans: [
          "Segoe UI Variable Text",
          "Segoe UI",
          "-apple-system",
          "BlinkMacSystemFont",
          "PingFang SC",
          "Hiragino Sans GB",
          "Microsoft YaHei UI",
          "Microsoft YaHei",
          "Noto Sans CJK SC",
          "Noto Sans SC",
          "system-ui",
          "sans-serif",
        ],
        mono: [
          "Cascadia Mono",
          "SFMono-Regular",
          "SF Mono",
          "Roboto Mono",
          "Menlo",
          "Monaco",
          "Consolas",
          "Liberation Mono",
          "monospace",
        ],
      },

      /* 高度三档：flat 只有描边、raised 是卡片、overlay 是浮层 */
      boxShadow: {
        flat: "none",
        hairline: "0 1px 1px 0 hsl(var(--shadow-color) / 0.04)",
        raised:
          "0 1px 2px 0 hsl(var(--shadow-color) / var(--shadow-alpha-raised)), 0 4px 12px -6px hsl(var(--shadow-color) / var(--shadow-alpha-raised))",
        overlay:
          "0 2px 8px -2px hsl(var(--shadow-color) / var(--shadow-alpha-overlay)), 0 16px 40px -12px hsl(var(--shadow-color) / var(--shadow-alpha-overlay))",
      },

      transitionDuration: {
        fast: "120ms",
        base: "180ms",
        slow: "260ms",
        DEFAULT: "180ms",
      },
      transitionTimingFunction: {
        DEFAULT: "cubic-bezier(0.2, 0, 0, 1)",
        exit: "cubic-bezier(0.4, 0, 1, 1)",
      },
    },
  },
  plugins: [animate],
} satisfies Config;
