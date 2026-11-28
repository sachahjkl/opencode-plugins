{
  description = "OpenCode plugins: agents send messages to each other and use your secrets without seeing them";

  inputs = {
    nixpkgs.url = "https://flakehub.com/f/NixOS/nixpkgs/0.1";
    git-hooks = {
      url = "https://flakehub.com/f/cachix/git-hooks.nix/0.1";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs = {
    nixpkgs,
    git-hooks,
    ...
  }: let
    system = "x86_64-linux";
    pkgs = nixpkgs.legacyPackages.${system};

    # The type packages and TypeScript, from package-lock.json: OpenCode itself provides @opencode/plugin at run time.
    nodeModules = pkgs.importNpmLock.buildNodeModules {
      npmRoot = ./.;
      inherit (pkgs) nodejs;
    };

    # Unit tests, the OpenBao tests against a dev server on loopback, and the type check. The keyring test needs a
    # desktop session, so it skips here.
    tests = pkgs.stdenvNoCC.mkDerivation {
      name = "opencode-plugins-tests";
      src = ./.;
      nativeBuildInputs = [pkgs.bun pkgs.nodejs pkgs.openbao];
      OPENCODE_SECRETS_OPENBAO_TEST = "1";
      buildPhase = ''
        export HOME=$TMPDIR
        ln -s ${nodeModules}/node_modules node_modules
        bun test
        node node_modules/typescript/bin/tsc --noEmit
      '';
      installPhase = "touch $out";
    };

    # One folder per plugin, without tests, for a "plugins" entry of opencode.jsonc:
    # "${opencode-plugins}/secrets". OpenCode resolves @opencode/plugin itself, so no node_modules is needed.
    plugins = pkgs.runCommand "opencode-plugins" {} ''
      mkdir -p $out
      for plugin in ${./src}/*/; do
        name=$(basename "$plugin")
        [ "$name" = md ] && continue
        mkdir -p "$out/$name"
        for file in "$plugin"*.ts; do
          case "$file" in *.test.ts) continue ;; esac
          cp "$file" "$out/$name/"
        done
      done
    '';

    preCommit = git-hooks.lib.${system}.run {
      src = ./.;
      package = pkgs.prek;
      hooks = {
        alejandra.enable = true;
        deadnix.enable = true;
        statix.enable = true;
        biome.enable = true;
      };
    };
  in {
    packages.${system}.default = plugins;

    checks.${system} = {
      inherit tests plugins;
      pre-commit = preCommit;
    };

    formatter.${system} = pkgs.alejandra;

    devShells.${system}.default = pkgs.mkShell {
      packages = preCommit.enabledPackages ++ [pkgs.bun pkgs.nodejs pkgs.libsecret pkgs.openbao];
      inherit (preCommit) shellHook;
    };
  };
}
