# Changelog

## [1.0.1](https://github.com/gregyjames/Evermark/compare/v1.0.0...v1.0.1) (2026-12-26)


### Bug Fixes

* block global shortcuts and file drops while vault is locked or closed ([d6bacb7](https://github.com/gregyjames/Evermark/commit/d6bacb7f32d3cb328b18cd4aff526622cc35085c))
* enable Tauri CSP and migrate frontend IPC off global __TAURI__ ([31b648b](https://github.com/gregyjames/Evermark/commit/31b648b4f5245684207713cf478c3401e22b3f81))
* guard async Inspector operations against bookmark and vault switches ([a9e6d9d](https://github.com/gregyjames/Evermark/commit/a9e6d9dae7ae9147c7aa1a98b1ddb0bb94a1e2fa))
* handle empty-title and filtered-out bookmarks in saveCreate metadata enrichment ([9af2005](https://github.com/gregyjames/Evermark/commit/9af20059898482426dbf7c34319f86418f6e464a))
* invalidate thumbnail cache and related links on external bookmark updates ([6131b62](https://github.com/gregyjames/Evermark/commit/6131b62c8ce58d1fc341e0b59797d148d52b39bc))
* restore keyboard focus on NeighborhoodGraphModal disposal ([c723393](https://github.com/gregyjames/Evermark/commit/c723393c7bfe911993065caf0e55430181374818))
* retry on AlreadyExists and only remove created temp files in atomic_write ([de7de4a](https://github.com/gregyjames/Evermark/commit/de7de4a1f5eb9c46458757a1e0d3b795d39b28f7))
* use unique 0o600 temp files with cleanup in crypto::atomic_write ([85e5e01](https://github.com/gregyjames/Evermark/commit/85e5e017df277d67216dc95629dcb2593013a01d))


### Performance Improvements

* guard always-mounted Inspector effects while closed ([621262e](https://github.com/gregyjames/Evermark/commit/621262e617878277fb752aef302ac7f279bfa624))
* lazy-load NotesModal and NeighborhoodGraphModal chunks ([17a40e5](https://github.com/gregyjames/Evermark/commit/17a40e5d196bb25e40fdade4d3a13695c1d1c245))
* scope dbGeneration bumps and thumbnailCache clears to database switches ([6c91843](https://github.com/gregyjames/Evermark/commit/6c91843c77ac26c9ae35811002337e02f2c518a3))

## 1.0.0 (2026-12-26)


### Features

* initial release under AGPLv3 ([df11f5f](https://github.com/gregyjames/Evermark/commit/df11f5f5f374b72c7d0572108284dc9d671ea743))

## Changelog
