import js from "@eslint/js";
import tseslint from "typescript-eslint";
export default tseslint.config(
  {
    ignores: ["**/dist/**", "test-results/**", "apps/api/src/db/generated/**"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
);
