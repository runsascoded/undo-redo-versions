import { defineConfig } from 'tsup'

export default defineConfig({
  entry: ['src/index.ts', 'src/react.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  splitting: true,  // One `Timeline` class, shared by the two entries
  sourcemap: true,
  clean: true,
  treeshake: true,
})
