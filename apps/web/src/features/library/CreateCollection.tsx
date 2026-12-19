import { useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useApiClient } from "../../api/ApiContext";
import { ApiError, isOutcomeUnknown } from "../../api/errors";
import { Button } from "../../ui/Button/Button";
import { Field } from "../accounts/Field";
import { formError } from "../accounts/formError";
import { usePostForm } from "../posts/usePostForm";
import { COLLECTIONS, collectionsKey, type Collection } from "./library";
import accounts from "../accounts/accounts.module.css";

/**
 * Новая коллекция (POST /me/collections, Name). При потере ответа название
 * остаётся в поле, повтор — только вручную после проверки библиотеки.
 */
export function CreateCollection({
  onCreated,
}: {
  onCreated?: (collection: Collection) => void;
}) {
  const api = useApiClient();
  const client = useQueryClient();
  const form = usePostForm();
  const [name, setName] = useState("");

  function submit(event: FormEvent) {
    event.preventDefault();
    const value = name.trim();
    if (!value) return form.show({ name: "Введите название." });
    void form.run(async () => {
      try {
        const created = await api.post<Collection>(COLLECTIONS, {
          name: value,
        });
        setName("");
        form.show({});
        void client.invalidateQueries({ queryKey: collectionsKey });
        onCreated?.(created);
      } catch (error) {
        if (isOutcomeUnknown(error))
          form.show(
            {},
            "Ответ не получен. Проверьте библиотеку перед повторной отправкой.",
          );
        else if (error instanceof ApiError && error.status === 422)
          form.show({ name: "Проверьте название коллекции." });
        else form.show({}, formError(error).message);
      }
    });
  }

  return (
    <form
      ref={form.formRef}
      className={accounts.form}
      noValidate
      onSubmit={submit}
    >
      <p
        ref={form.messageRef}
        className={accounts.message}
        role="alert"
        tabIndex={-1}
      >
        {form.message}
      </p>
      <Field
        label="Название коллекции"
        name="name"
        value={name}
        onChange={(event) => setName(event.target.value)}
        error={form.errors.name}
      />
      <div className={accounts.actions}>
        <Button type="submit" variant="secondary" disabled={form.pending}>
          {form.pending ? "Создаём…" : "Создать коллекцию"}
        </Button>
      </div>
    </form>
  );
}
