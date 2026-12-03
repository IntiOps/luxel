import { Action, Collection, Stack, Status, Text, View } from '@luxel-framework/ui';

export default function Report() {
  return (
    <View title="Report" dataClass="public">
      <Text id="title" as="h1">Collections by month</Text>
      <Stack as="table" className="table">
        <Collection bind="report.months" itemKey="id" maxItems={12} as="tbody" label="Months">
          {(m) => (
            <Stack as="tr">
              <Text as="td">{m.month}</Text>
              <Text as="td">{m.total}</Text>
            </Stack>
          )}
        </Collection>
      </Stack>
      <Stack as="table" className="table">
        <Collection bind="report.agencies" itemKey="id" maxItems={10} as="tbody" label="Agencies">
          {(a) => (
            <Stack as="tr">
              <Text as="td">{a.name}</Text>
              <Text as="td">{a.total}</Text>
            </Stack>
          )}
        </Collection>
      </Stack>
      <Action id="refresh" event="report.refresh" status="result">Refresh</Action>
      <Action id="sync" event="report.sync" status="result">Bring up to date</Action>
      <Action id="add" event="report.add" status="result">Add</Action>
      <Action id="save" event="report.save" status="result">Save</Action>
      <Status id="result" />
    </View>
  );
}
