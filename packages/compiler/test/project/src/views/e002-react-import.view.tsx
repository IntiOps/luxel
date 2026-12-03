// expect: LUXEL-E002 3:19
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';
import React from 'react';

export default () => (
  <View title="React" dataClass="internal">
    <Text id="t">{String(React)}</Text>
  </View>
);
