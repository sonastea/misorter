import { Description, DialogTitle } from "@headlessui/react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";

/**
 * Both items of a battle in full, for when a card shows only the start of
 * a long one. A dialog, so reading never moves the choices.
 */
const SortFullItems = ({
  left,
  right,
  onClose,
}: {
  left: string;
  right: string;
  onClose: () => void;
}) => (
  <Dialog className="confirmModal-dialog" open onClose={onClose}>
    <div className="confirmModal-modal">
      <DialogContent className="confirmModal-panel sort-fullItems">
        <DialogTitle className="confirmModal-title">This battle</DialogTitle>
        <Description className="confirmModal-description">
          Both items in full. Close to choose.
        </Description>
        {[
          { side: "Left", text: left },
          { side: "Right", text: right },
        ].map(({ side, text }) => (
          <section
            key={side}
            className="sort-fullItem"
            aria-label={`${side} item`}
          >
            <h3>{side}</h3>
            <p>{text}</p>
          </section>
        ))}
        <div className="confirmModal-buttonContainer">
          <Button onClick={onClose}>Close</Button>
        </div>
      </DialogContent>
    </div>
  </Dialog>
);

export default SortFullItems;
