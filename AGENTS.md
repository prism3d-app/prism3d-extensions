# Working in Prism3D Extensions

- Check the branch and working tree. Start from `origin/main` and use a PR.
  Read the [package contract and checks](README.md) before editing.
- Compare [Today and Target](https://github.com/prism3d-app/prism3d-architecture)
  and follow [ecosystem review](https://github.com/prism3d-app/prism3d-architecture/blob/main/CONTRIBUTING.md)
  before changing package identity, host permissions, worker imports or limits.
  Link the decision, affected consumers and tests in the PR.
- Keep package verification separate from host authorization and engine
  qualification. Use synthetic packages and test both refusal and recovery.
  Don't widen `serial-v1` to accommodate a new runtime.
