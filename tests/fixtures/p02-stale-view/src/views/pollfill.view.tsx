import { Action, Collection, Status, View } from '@luxel-framework/ui';

export default () => (
  <View title="Contact choices" dataClass="internal">
    <Collection bind="rows" itemKey="id" maxItems={1}>
      {(contact) => <Action event="poll.mark" param={contact.id} status="result">{contact.label}</Action>}
    </Collection>
    <Action id="look" event="poll.look" poll>Look</Action>
    <Status id="result" />
  </View>
);
