# Dev notes

## Bundling

The extension will be packed with webpack into the `dist` folder.

In `package.json` is the entry point set to the dist folder `"main": "./dist/extension.js"`

## Debugging

The `dist` order is also used for debugging. Here you can no longer perform a direct hot swap via Reload Extension.
Instead, you have to restart debugging so that the changes are applied.

If you want to have the debug on `out` as usual, then you have to change the following things:

- `launch.json`:
  - `outFiles`: `dist` to `out`
  - `"preLaunchTask": "${defaultBuildTask}"`
- `package.json`: `"main": "./out/extension.js"`

**Do not commit those changes!**

## Docker

The e2e tests start the databases they need in containers. Under Linux and macOS `docker` is used by
default, under Windows `podman` is used.

On Windows, podman must be installed and the podman machine must be running
(`podman machine start`). Running the e2e tests with docker inside WSL (`wsl docker`) is no longer
supported.

### Podman under Linux (optional)

Under Linux the e2e tests use `docker` by default, because the CI pipeline relies on the Docker
installation of the `ubuntu-latest` runners. If you prefer podman locally under Linux anyway, override
the command with the environment variable `CONTAINER_COMMAND`, for example in your `~/.bashrc` or
`~/.profile`:

```sh
export CONTAINER_COMMAND=podman
```

A plain `alias docker=podman` in `~/.bashrc` does **not** work for this: the tests execute their
commands through `child_process.exec`, which uses a non-interactive shell. Such a shell neither loads
`~/.bashrc` nor expands aliases. An exported environment variable is inherited by the test process, so
it does work. If the tests are started from an application that does not source your shell profile,
you can alternatively put a wrapper script named `docker` into a directory that is part of your
`PATH`:

```sh
mkdir -p ~/.local/bin
printf '#!/bin/sh\nexec podman "$@"\n' > ~/.local/bin/docker
chmod +x ~/.local/bin/docker
```

Make sure `~/.local/bin` is in your `PATH`, then verify with `command -v docker` (it should point to
the wrapper) and `docker --version`.

Default, docker will use `localhost` as docker ip. If you want a different ip, then you should set `DOCKER_IP`.
