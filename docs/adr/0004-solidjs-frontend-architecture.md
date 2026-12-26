# 0004: SolidJS + Vite Frontend Architecture

- **Status:** Accepted
- **Date:** 2026-12-25

## Context

Evermark's original frontend was built with imperative vanilla TypeScript modules (`main.ts`, `state.ts`, `list.ts`, `sidebar.ts`, `inspector.ts`, `vault.ts`, `theme.ts`) bundled by `scripts/build-ui.ts`. While fast, every mutation required manual DOM updates and threading callback bags (`inspectorCb`, `sidebarCb`, `listCb`, `vaultCb`) across modules to coordinate re-renders. As the UI grows (overlays, popovers, drag-and-drop, inline editing), manual DOM choreography becomes harder to maintain.

## Decision

Migrate the frontend to **SolidJS 1.9 + Vite (`vite-plugin-solid`)** while keeping all Rust backend code, CSS (`ui/styles/`), and the lazy-loaded Three.js `sylva-scene.ts` backdrop unchanged:

1. **Centralized reactive store (`ui/src/store.ts`):** Uses `createStore` and `createSignal` so components subscribe directly to the exact fields they render.
2. **Fine-grained updates:**
   - `reconcile(..., { key: "id" })` diffs `bookmarks`, `folders`, and `tags` in place so `<For>` preserves existing DOM nodes and decoded favicon `<img>` elements.
   - `createSelector` keeps row and folder selection updates **O(1)**.
   - `batch()` coalesces multi-signal updates (`loadOverview`, `onDatabaseSwitched`, `lockVault`, `initVaultOnLoad`).
   - `classList` toggles individual classes without rewriting full `className` strings.
   - `<Show>` unmounts closed overlays and popovers (keeping `#inspector` mounted for its CSS slide transition).
   - SolidJS refs replace imperative `document.getElementById` lookups in `App.tsx`, and `MOD_KEY` renders platform shortcut labels directly in JSX.

## Alternatives Considered

- **React:** Significantly heavier runtime and virtual DOM diffing overhead; requires manual memoization (`React.memo`, `useMemo`) to match fine-grained updates.
- **Svelte 5:** Strong peer with similar runtime performance, but `.svelte` single-file components require Svelte-specific language tooling instead of standard `.tsx` with `tsc --noEmit` and Biome.
- **Staying on vanilla TypeScript:** Lowest dependency footprint, but higher boilerplate and manual re-render coordination as features expand.
- **Rust WASM (Leptos / Dioxus):** Slower UI iteration loop and awkward interop with the existing Three.js scene and CSS.

## Consequences

- **Positive:** Tiny main bundle (~83 kB minified / ~25.5 kB gzipped including SolidJS), direct DOM updates without virtual DOM overhead, native TypeScript + Biome support, and simpler component code with zero callback bags.
- **Trade-off:** Adds `solid-js`, `vite`, and `vite-plugin-solid` to the frontend toolchain (replacing `scripts/build-ui.ts`); `sylva-scene.ts` remains lazy-loaded in a separate chunk.
