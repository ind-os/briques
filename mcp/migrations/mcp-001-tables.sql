-- Les tables de la brique mcp : les clients OAuth, les connexions qu'un sujet leur donne, les codes d'autorisation et
-- les jetons ; les émetteurs de confiance, qui signent l'identité d'un membre de leur organisation, et les assertions
-- déjà présentées. Un sujet est le texte par lequel l'OS nomme qui accorde l'accès : la brique ne le lit pas. Un code
-- et un jeton ne sont gardés que par leur empreinte : le sha256 de leur texte, en hexadécimal.

-- Un client : un logiciel qui s'est enregistré lui-même, avec ses adresses de retour, ou qui se présente par l'adresse
-- de son document (Client ID Metadata Document), d'où viennent son nom et ses adresses de retour ; lu_le dit quand la
-- brique l'a lu.
create table mcp_client (
  id uuid primary key default gen_random_uuid(),
  nom text not null,
  redirections text[] not null,
  adresse text unique,
  lu_le timestamptz,
  cree_le timestamptz not null default now()
);

-- Un émetteur de confiance : l'adresse sous laquelle il signe.
create table mcp_emetteur (
  adresse text primary key,
  cree_le timestamptz not null default now()
);

-- Une connexion : l'accès qu'un sujet donne à un client. Une connexion ouverte par un émetteur porte son adresse : une
-- seule par client et par sujet, retirée avec lui.
create table mcp_connexion (
  id uuid primary key default gen_random_uuid(),
  client uuid not null references mcp_client on delete cascade,
  sujet text not null,
  emetteur text references mcp_emetteur on delete cascade,
  cree_le timestamptz not null default now(),
  utilisee_le timestamptz
);
create index mcp_connexion_sujet on mcp_connexion (sujet);
create unique index mcp_connexion_emetteur on mcp_connexion (client, sujet, emetteur) where emetteur is not null;

-- Un code d'autorisation, à usage unique : lié au client, au sujet, à l'adresse de retour et au défi PKCE.
create table mcp_code (
  empreinte text primary key,
  client uuid not null references mcp_client on delete cascade,
  sujet text not null,
  redirection text not null,
  defi text not null,
  expire_le timestamptz not null
);

-- Un jeton d'une connexion : d'accès, ou de renouvellement.
create table mcp_jeton (
  empreinte text primary key,
  connexion uuid not null references mcp_connexion on delete cascade,
  sorte text not null check (sorte in ('acces', 'renouvellement')),
  expire_le timestamptz not null
);
create index mcp_jeton_connexion on mcp_jeton (connexion);

-- Une assertion présentée, gardée jusqu'à son échéance : elle sert une fois.
create table mcp_assertion (
  emetteur text not null,
  jti text not null,
  expire_le timestamptz not null,
  primary key (emetteur, jti)
);
