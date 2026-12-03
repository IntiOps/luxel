import { Action, Collection, Field, Stack, Status, Text, View } from '@luxel-framework/ui';

export default function Sheet() {
  return (
    <View title="Sheet" dataClass="public">
      <Text id="title" as="h1">Lines</Text>
      <Stack as="table" className="table">
        <Collection bind="sheet.lines" itemKey="id" maxItems={5} as="tbody" label="Lines">
          {(line) => (
            <Stack as="tr">
              <Stack as="td">
                <Field name="qty" label="Quantity" type="integer" min={1} max={99} maxLength={2} />
              </Stack>
              <Text as="td">{line.note}</Text>
            </Stack>
          )}
        </Collection>
      </Stack>
      <Action id="add" event="sheet.add" fields={['lines']} status="result">Add a line</Action>
      <Action id="push" event="sheet.push" status="result">Push a line</Action>
      <Status id="result" />
    </View>
  );
}
