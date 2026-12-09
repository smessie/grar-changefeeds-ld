-- A second database for LDIO's state (cursor and object states); the LDES Server uses POSTGRES_DB (ldes).
CREATE USER ldio WITH PASSWORD 'ldio';
CREATE DATABASE ldio OWNER ldio;
