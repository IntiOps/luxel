// expect: LUXEL-E028
import { Action, Collection, Stack, Text, View } from '@luxel-framework/ui';

export default () => (
  <View title="Corpus" dataClass="internal">
    <Collection bind="list.rows" itemKey="id" maxItems={10} as="tbody">
      {(r) => (
        <Stack as="tr">
          <Text as="td" className={r.css as unknown as string}>{r.label}</Text>
          <Stack as="td">
            <Action event="row.open" param={r.id}>Abrir</Action>
          </Stack>
        </Stack>
      )}
    </Collection>
  </View>
);
