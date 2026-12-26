{
  "targets": [
    {
      "target_name": "clk_sim_addon",
      "sources": ["clk_sim_addon.c"],
      "include_dirs": ["../prebuilt/include"],
      # The node-gyp of Debian and Ubuntu links addons to the system's libnode. Electron has its
      # own Node: with a second one in the process it crashes. Node-API comes from the host.
      "libraries!": ["-lnode"],
      "conditions": [["OS=='linux'", { "libraries": ["-ldl", "-lpthread"] }]]
    }
  ]
}
