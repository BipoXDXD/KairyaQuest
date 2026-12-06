export interface BuildAsset {
  readonly path: string
  readonly revision: string
  readonly mime: string
  readonly public: boolean
}

export interface PrecacheManifest {
  readonly buildId: string
  readonly shell: string
  readonly assets: readonly BuildAsset[]
}
