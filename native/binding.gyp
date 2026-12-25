{
  "targets": [
    {
      "target_name": "clk_sim_addon",
      "sources": ["clk_sim_addon.c"],
      "include_dirs": ["../prebuilt/include"],
      "conditions": [["OS=='linux'", { "libraries": ["-ldl", "-lpthread"] }]]
    }
  ]
}
