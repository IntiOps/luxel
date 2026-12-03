# @luxel-framework/ui

Build-time TSX components for Luxel views. The compiler turns a view into a template the server fills.

## Install

Follow [Getting started](../../docs/guide/getting-started.md) to install the local tarballs.
The scaffolded app includes this package.

## Example

```tsx
// src/views/home.view.tsx
import { Text, View } from '@luxel-framework/ui';

export default function Home() {
  return (
    <View title="Home" dataClass="public">
      <Text id="title" as="h1">Home</Text>
    </View>
  );
}
```

See [Views](../../docs/guide/views.md) for the component catalog, TSX setup, and bindings.
