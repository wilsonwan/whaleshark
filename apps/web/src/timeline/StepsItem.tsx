import { changeProjectChat, useProjectChat } from "../missions";
import { MenuCheckboxItem } from "../ui/Menu";

/** Shows the steps of the coordinator in the chats of all projects on this device, or hides them. */
export function StepsItem() {
  const { steps } = useProjectChat();
  return (
    <MenuCheckboxItem
      checked={steps}
      onCheckedChange={(next) => changeProjectChat({ steps: next })}
    >
      Show the steps
    </MenuCheckboxItem>
  );
}
