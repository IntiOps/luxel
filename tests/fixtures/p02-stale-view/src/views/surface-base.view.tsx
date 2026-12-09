import { Action, Collection, Status, View } from '@luxel-framework/ui';

export default () => (
  <View title="Selected contact" dataClass="internal">
    <Collection bind="rows" itemKey="id" maxItems={1}>
      {(contact) => <Action event="surface.mark" param={contact.id} status="result">{contact.label}</Action>}
    </Collection>
    <Status id="result" />
  </View>
);
