// 个人信息页里和头像有关的部分：名字下面的小标签，和「头像审核」卡片。
import { useState } from "react";
import { Alert, View } from "react-native";
import { useRouter, type Href } from "expo-router";
import { Button, Text } from "react-native-paper";
import { PeopleTag } from "@/modules/people/ui";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { employeeAvatarApi } from "./api";
import { avatarErrorKey } from "./errors";
import { useAvatarDates, useSetMyAvatar } from "./hooks";
import { resolveStatusTag } from "./logic";
import { AVATAR_ROUTES } from "./routes";
import type { MyAvatar } from "./types";
import { Card, Fact, HalfBodyPhoto, Notice, styles } from "./ui";

export function MyAvatarTag({ mine }: { mine: MyAvatar }) {
  const { t } = useAppTranslation("employeeAvatar");
  const dates = useAvatarDates();
  const tag = resolveStatusTag(mine);
  if (!tag) return null;
  const label = tag === "missing" && mine.dueAt ? t("tag.missingBy", { date: dates.day(mine.dueAt) }) : t(`tag.${tag}`);
  return <PeopleTag label={label} tone={tag === "rejected" ? "red" : "amber"} />;
}

export function MyAvatarCard({ mine }: { mine: MyAvatar }) {
  const { t } = useAppTranslation(["employeeAvatar", "common"]);
  const router = useRouter();
  const dates = useAvatarDates();
  const setMine = useSetMyAvatar();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const shoot = () => router.push(AVATAR_ROUTES.capture as Href);
  const confirm = (key: "withdraw" | "remove", action: () => Promise<MyAvatar>) =>
    Alert.alert(t(`mine.${key}Title`), t(`mine.${key}Hint`), [
      { text: t("common:actions.cancel"), style: "cancel" },
      {
        text: t(`mine.${key}`),
        style: "destructive",
        onPress: () => {
          setBusy(true);
          setError(null);
          action()
            .then(setMine, setError)
            .finally(() => setBusy(false));
        },
      },
    ]);

  const problem = error ? <Notice tone="red" icon="alert-circle-outline" title={t(avatarErrorKey(error))} /> : null;
  const shootButton = (label: string) => <Button mode="contained" disabled={busy} onPress={shoot}>{label}</Button>;

  const removeButton = (
    <Button mode="outlined" style={styles.button} disabled={busy} loading={busy} onPress={() => confirm("remove", employeeAvatarApi.removeCurrent)}>{t("mine.remove")}</Button>
  );

  if (mine.status === "Pending") {
    return (
      <Card title={t("mine.reviewTitle")}>
        <View style={styles.row}>
          <HalfBodyPhoto uri={mine.pendingPhotoUrl} width={96} label={t("photoLabel")} />
          <View style={styles.grow}>
            <Fact label={t("mine.submitted")} value={dates.time(mine.submittedAt)} />
            <Fact label={t("mine.status")} value={t("mine.waiting")} tone="amber" />
          </View>
        </View>
        <Text style={styles.hint}>{t(mine.hasCurrent ? "mine.pendingHintOld" : "mine.pendingHint")}</Text>
        {problem}
        <View style={styles.footer}>
          <Button mode="outlined" style={styles.button} disabled={busy} loading={busy} onPress={() => confirm("withdraw", employeeAvatarApi.withdraw)}>{t("mine.withdraw")}</Button>
          <Button mode="outlined" style={styles.button} disabled={busy} onPress={shoot}>{t("mine.shootAnother")}</Button>
        </View>
      </Card>
    );
  }
  if (mine.status === "Rejected") {
    return (
      <Card title={t("mine.reviewTitle")}>
        <Notice
          tone="red"
          icon="close-circle-outline"
          title={t(`rejectReasons.${mine.rejectReason ?? "Other"}`)}
          body={[mine.decidedByName, dates.time(mine.decidedAt)].filter(Boolean).join(" · ")}
        />
        {mine.rejectNote ? <Text style={styles.checkText}>{t("mine.note", { note: mine.rejectNote })}</Text> : null}
        {mine.hasCurrent ? (
          // 新的被退回，同事看到的还是旧的：旧的也要能随时撤下。
          <>
            <View style={styles.row}>
              <HalfBodyPhoto uri={mine.currentPhotoUrl} width={96} label={t("photoLabel")} />
              <Text style={[styles.hint, styles.grow]}>{t("mine.rejectedHintOld")}</Text>
            </View>
            {problem}
            <View style={styles.footer}>
              {removeButton}
              <Button mode="contained" style={styles.button} disabled={busy} onPress={shoot}>{t("mine.shootAgain")}</Button>
            </View>
          </>
        ) : (
          <>
            <Text style={styles.hint}>{t("mine.rejectedHint")}</Text>
            {shootButton(t("mine.shootAgain"))}
          </>
        )}
      </Card>
    );
  }
  if (!mine.hasCurrent) return shootButton(t("mine.shoot"));
  return (
    <Card title={t("mine.currentTitle")}>
      <View style={styles.row}>
        <HalfBodyPhoto uri={mine.currentPhotoUrl} width={96} label={t("photoLabel")} />
        <Text style={[styles.hint, styles.grow]}>{t("mine.currentHint")}</Text>
      </View>
      {problem}
      <View style={styles.footer}>
        {removeButton}
        <Button mode="outlined" style={styles.button} disabled={busy} onPress={shoot}>{t("mine.shootAnother")}</Button>
      </View>
    </Card>
  );
}
