// 处理一条服务器没收下的录入：选子项、选商品，或者拍张照转成待认领。数量和录入时刻都是原来的，编号也不变，不会多算。
// 录数量页和核对页共用。
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { Button, Text } from "react-native-paper";
import { packStyles } from "@/modules/packing/components/pack-ui";
import { useSubmitLock } from "@/modules/store-cash/use-submit-lock";
import { photoProblemLabel } from "../labels";
import { formatQuantity } from "../logic";
import { deletePhoto, pickPhotos } from "../photos";
import { ChooseChildCard, ChooseProductCard } from "./choose-cards";
import { UnknownCard } from "./count-card";
import { slotOf, type DraftLine, type PendingEntry } from "./draft";
import { keepPhoto } from "./photo-files";
import type { StocktakeSession } from "./session";
import { useStocktakeText } from "./text";
import type { CountProduct } from "./types";

export function SettleProblem({ countGuid, entry, lines, session, onClose }: {
  countGuid: string;
  entry: PendingEntry;
  lines: readonly DraftLine[];
  session: StocktakeSession;
  /** 处理好了，或者先放着 */
  onClose: () => void;
}) {
  const { t, tr } = useStocktakeText();
  const { busy, run } = useSubmitLock();
  const { entryId, slot, quantity, problem } = entry;
  // 录的时候认得、之后商品被删了的没有码：拿货号去认领。
  const code = entry.code ?? slot?.itemNumber ?? slot?.productCode ?? "";
  const [product, setProduct] = useState<CountProduct | undefined>(problem?.status === "choose-child" ? problem.product : undefined);
  const [photo, setPhoto] = useState<string | null>(null);
  const [message, setMessage] = useState("");

  const save = (task: () => Promise<void>) => run(async () => {
    try {
      await task();
      onClose();
    } catch {
      setMessage(t("count.saveFailed"));
    }
  });
  const choose = (chosen: CountProduct, setCodeId: string) => save(() => session.resolve(countGuid, entryId, slotOf(chosen, setCodeId)));

  const takePhoto = () => run(async () => {
    const { uris: [taken], problem: photoProblem } = await pickPhotos("camera", 1);
    setMessage(photoProblem ? photoProblemLabel(photoProblem, tr) : "");
    if (!taken) return;
    if (photo) deletePhoto(photo);
    setPhoto(taken);
  });
  const claim = () => save(async () => {
    // 照片留不下来也照样记：码和数量更要紧。
    const photoFile = photo ? await keepPhoto(photo).catch(() => undefined) : undefined;
    await session.addUnclaimed(countGuid, { code, quantity, photoFile }, entryId);
  });
  const close = () => {
    if (photo) deletePhoto(photo);
    onClose();
  };

  return (
    <View style={styles.wrap}>
      {product ? (
        <ChooseChildCard product={product} lines={lines} onChoose={(chosen) => void choose(product, chosen.setCodeId)} onClose={close} />
      ) : problem?.status === "choose-product" ? (
        <ChooseProductCard
          code={code}
          products={problem.candidates}
          onChoose={(chosen) => (chosen.children.length > 0 ? setProduct(chosen) : void choose(chosen, ""))}
          onClose={close}
        />
      ) : (
        <UnknownCard
          code={code}
          quantity={<Text style={styles.quantity}>{formatQuantity(quantity)}</Text>}
          photo={photo}
          onTakePhoto={() => void takePhoto()}
          onClose={close}
        >
          <Button
            mode="contained"
            loading={busy}
            disabled={busy}
            onPress={() => void claim()}
            style={[packStyles.button, styles.save]}
            contentStyle={packStyles.buttonContent}
          >
            {t("unknown.save")}
          </Button>
        </UnknownCard>
      )}
      {message ? <Text accessibilityLiveRegion="polite" style={packStyles.errorText}>{message}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 8 },
  quantity: { fontSize: 22, lineHeight: 28, fontWeight: "700", fontVariant: ["tabular-nums"] },
  save: { marginTop: 12 },
});
