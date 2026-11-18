{
  description = "OpenCode plugins: messages between sessions, and secrets kept in the system keyring";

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

    # Unit tests and the type check. The keyring test is opt-in and skips here.
    tests = pkgs.stdenvNoCC.mkDerivation {
      name = "opencode-plugins-tests";
      src = ./.;
      nativeBuildInputs = [pkgs.bun pkgs.nodejs];
      buildPhase = ''
        ln -s ${nodeModules}/node_modules node_modules
        bun test
        node node_modules/typescript/bin/tsc --noEmit
      '';
      installPhase = "touch $out";
    };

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
    checks.${system} = {
      inherit tests;
      pre-commit = preCommit;
    };

    formatter.${system} = pkgs.alejandra;

    devShells.${system}.default = pkgs.mkShell {
      packages = preCommit.enabledPackages ++ [pkgs.bun pkgs.nodejs pkgs.libsecret];
      inherit (preCommit) shellHook;
    };
  };
}
