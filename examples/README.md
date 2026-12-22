# Examples

Example plugins in this folder that connect an agent to the hub. Both use invented agents: they call no model and cost nothing.

| Folder                                               | For                                                                                              |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| [`provider-tutorial`](provider-tutorial/README.md)   | learning: the code of the [step-by-step guide](../docs/plugins/README.md). Start here            |
| [`provider-reference`](provider-reference/README.md) | looking things up: every ability of the protocol, also the rare ones. The hub's own tests use it |

Your own plugin does not have to live here. The guide shows how to [keep it in its own folder](../docs/plugins/12-connect.md). To try something quickly, copy `provider-tutorial` to `examples/my-agent` and give the copy another name in its `package.json`; the test runner finds every folder in `examples`.

An example of an interface of one's own is planned; see [the main README](../README.md#extend-it).
