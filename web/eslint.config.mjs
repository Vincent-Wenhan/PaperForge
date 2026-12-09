import next from "eslint-config-next/core-web-vitals";

export default [
  ...next,
  // Compiler migration diagnostics remain visible while the app runs without React Compiler.
  { rules: { "react-hooks/set-state-in-effect": "warn", "react-hooks/preserve-manual-memoization": "warn" } },
  { ignores: [".next/**", "public/**", "playwright-report/**", "test-results/**"] },
];
