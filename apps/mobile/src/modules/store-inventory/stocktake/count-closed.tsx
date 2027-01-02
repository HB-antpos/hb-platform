import { ScrollView, StyleSheet, View } from "react-native";
import { Button, Text } from "react-native-paper";
import { EmptyState } from "@/components/ui/EmptyState";
import { packStyles } from "@/modules/packing/components/pack-ui";
import { formatQuantity } from "../logic";
import type { CountState, StocktakeSession } from "./session";
import { SlotRow } from "./slot-row";
import { useStocktakeText } from "./text";
import { useOpenRecord } from "./use-stocktake";

/** 正盘着（或正核对着），别人已经把这张单提交、作废了。手机上还剩的都没记进去，列出来，人看过了才清掉。 */
export function CountClosed({ storeCode, count, session }: { storeCode: string; count: CountState; session: StocktakeSession }) {
  const { t } = useStocktakeText();
  const openRecord = useOpenRecord(storeCode);
  const { countGuid } = count.local;
  const { entries, unclaimed } = count.draft;
  const lost = [
    ...entries.map(({ entryId, slot, problem, code, quantity }) => ({ entryId, slot: slot ?? problem?.product, code, quantity })),
    ...unclaimed.map(({ entryId, code, quantity }) => ({ entryId, slot: undefined, code, quantity })),
  ];
  const title = count.sheet?.count.status === "voided" ? t("closed.voided") : t("closed.submitted");
  const leave = () => {
    void session.forget(countGuid);
    openRecord(countGuid);
  };
  if (lost.length === 0) return <EmptyState title={title} actionLabel={t("closed.view")} onAction={leave} />;
  return (
    <>
      <ScrollView style={packStyles.flex} contentContainerStyle={packStyles.body}>
        <Text style={styles.title}>{title}</Text>
        <Text style={packStyles.muted}>{t("closed.lost", { count: lost.length })}</Text>
        <View style={packStyles.cardList}>
          {lost.map(({ entryId, slot, code, quantity }) => (
            <SlotRow key={entryId} slot={slot} code={code} right={<Text style={packStyles.strong}>{formatQuantity(quantity)}</Text>} />
          ))}
        </View>
      </ScrollView>
      <View style={packStyles.bar}>
        <Button mode="contained" onPress={leave} style={packStyles.button} contentStyle={packStyles.buttonContent}>
          {t("closed.gotIt")}
        </Button>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 17, lineHeight: 24, fontWeight: "700" },
});
