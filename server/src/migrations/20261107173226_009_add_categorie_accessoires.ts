import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
	await knex("categories").insert({ nom: "Accessoire" });
}

export async function down(knex: Knex): Promise<void> {
	await knex("categories").where({ nom: "Accessoire" }).del();
}
