// expect: LUXEL-E002 4:19
// react: import React
// alternative: @luxel-framework/ui
import React from 'react';
import { Text, View } from '@luxel-framework/ui';
export default () => (<View title="Cart" dataClass="internal"><Text id="t">{String(React)}</Text></View>);
