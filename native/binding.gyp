{
  "targets": [
    {
      "target_name": "clkdrv_addon",
      "sources": ["clkdrv_addon.c"],
      "include_dirs": ["../include"],
      "conditions": [["OS=='linux'", { "libraries": ["-ldl"] }]]
    }
  ]
}
