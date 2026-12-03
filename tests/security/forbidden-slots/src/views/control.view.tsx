// expect: none
import { Action, Collection, Stack, Text, View } from '@luxel-framework/ui';

export default () => (
  <View title="Corpus" dataClass="internal">
    {/* Sprint 12 (S12-9): a <tbody> lives inside a <table>, or the browser drops its start tag. */}
    <Stack as="table">
    <Collection bind="list.rows" itemKey="id" maxItems={10} as="tbody">
      {(r) => (
        <Stack as="tr">
          <Text as="td" >{r.label}</Text>
          <Stack as="td">
            <Action event="row.open" param={r.id}>Abrir</Action>
          </Stack>
        </Stack>
      )}
    </Collection>
    </Stack>
  </View>
);
