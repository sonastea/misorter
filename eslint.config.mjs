import eslintReact from "@eslint-react/eslint-plugin";
import eslint from "@eslint/js";
import prettier from "eslint-plugin-prettier/recommended";
import reactHooks from "eslint-plugin-react-hooks";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig([
  eslint.configs.recommended,
  tseslint.configs.recommended,
  prettier,
  {
    files: ["**/*.{js,jsx,ts,tsx}"],
    plugins: {
      "react-hooks": reactHooks,
    },
    languageOptions: {
      parserOptions: {
        ecmaFeatures: {
          jsx: true,
        },
      },
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
    },
  },
  {
    files: ["**/*.{ts,tsx}"],
    extends: [eslintReact.configs["recommended-typescript"]],
    rules: {
      // Covered by eslint-plugin-react-hooks; avoid double reporting.
      "@eslint-react/exhaustive-deps": "off",
      "@eslint-react/purity": "off",
      "@eslint-react/rules-of-hooks": "off",
      "@eslint-react/set-state-in-effect": "off",
      "@eslint-react/dom-no-unknown-property": [
        "warn",
        { ignore: ["key", "xmlns", "viewBox", "fill", "d"] },
      ],
    },
  },
  {
    files: ["**/*.{js,cjs,mjs}"],
    languageOptions: {
      globals: {
        module: "readonly",
        require: "readonly",
        process: "readonly",
        __dirname: "readonly",
        __filename: "readonly",
      },
    },
  },
  {
    ignores: [
      "node_modules/**",
      "dist/**",
      "dist-profile/**",
      "test-results/**",
      "playwright-report/**",
      "build/**",
      ".vite/**",
      ".wrangler/**",
      ".next/**",
      ".tanstack/**",
      "src/routeTree.gen.ts",
      "public/sw.js",
      "public/sw.js.map",
      "public/worker-*.js",
      "public/worker-*.js.map",
      "public/workbox-*.js",
      "public/workbox-*.js.map",
    ],
  },
]);
